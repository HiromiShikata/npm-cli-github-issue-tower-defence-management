import {
  createQueuedWriteTargetResolver,
  createLiveStatusReplayGuard,
  currentExpectedStatusName,
  resolveQueuedWriteMethods,
  runWithExpectedStatusName,
  routeQueuedWriteTokenKey,
} from './consoleRateLimitWriteRouting';
import {
  resendQueuedRateLimitWrites,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';

const queuedWrite = (
  overrides: Partial<RateLimitQueuedWrite> = {},
): RateLimitQueuedWrite => ({
  id: 'write-1',
  tokenKey: 'https://github.com/acme/portal/issues/1',
  method: 'postComment',
  args: ['issue-1', 'body'],
  enqueuedAt: '2026-10-25T00:00:00.000Z',
  rateLimitResetAt: null,
  resendAttempts: 0,
  expectedStatusName: null,
  ...overrides,
});

const inMemoryQueue = (
  items: RateLimitQueuedWrite[] = [],
): RateLimitWriteQueue => {
  const stored = [...items];
  return {
    append: (item) => stored.push(item),
    list: () => [...stored],
    update: (item) => {
      const index = stored.findIndex((storedItem) => storedItem.id === item.id);
      if (index >= 0) stored[index] = item;
    },
    remove: (id) => {
      const index = stored.findIndex((item) => item.id === id);
      if (index >= 0) stored.splice(index, 1);
    },
    deadLetter: (id) => {
      const index = stored.findIndex((item) => item.id === id);
      if (index >= 0) stored.splice(index, 1);
    },
  };
};

describe('routeQueuedWriteTokenKey', () => {
  it('routes realistic queued-write token keys', () => {
    const cases: Array<{
      tokenKey: string;
      expected: ReturnType<typeof routeQueuedWriteTokenKey>;
    }> = [
      {
        tokenKey: 'https://github.com/acme/portal/issues/178',
        expected: { kind: 'repository', owner: 'acme', repo: 'portal' },
      },
      {
        tokenKey: 'https://github.com/acme/portal/pull/31',
        expected: { kind: 'repository', owner: 'acme', repo: 'portal' },
      },
      {
        tokenKey: 'https://github.com/orgs/acme/projects/18',
        expected: { kind: 'project' },
      },
      {
        tokenKey: 'https://github.com/projects/18',
        expected: null,
      },
      { tokenKey: 'not-a-github-url', expected: null },
    ];

    expect(
      cases.map(({ tokenKey }) => routeQueuedWriteTokenKey(tokenKey)),
    ).toEqual(cases.map(({ expected }) => expected));
  });
});

describe('createLiveStatusReplayGuard', () => {
  it('allows updateStatus entries only when the owner saw the live status', async () => {
    const cases: Array<{
      storedStatusName: string | null;
      liveStatusName: string | null;
      expected: boolean;
      expectedReadCalls: number;
      expectedLogParts: string[];
    }> = [
      {
        storedStatusName: 'Preparation',
        liveStatusName: 'Preparation',
        expected: true,
        expectedReadCalls: 1,
        expectedLogParts: [],
      },
      {
        storedStatusName: 'Preparation',
        liveStatusName: 'preparation',
        expected: true,
        expectedReadCalls: 1,
        expectedLogParts: [],
      },
      {
        storedStatusName: 'Awaiting Workspace',
        liveStatusName: 'Preparation',
        expected: false,
        expectedReadCalls: 1,
        expectedLogParts: [
          'write-1',
          'https://github.com/acme/portal/issues/1',
          'Awaiting Workspace',
          'Preparation',
          'skipped',
        ],
      },
      {
        storedStatusName: 'Preparation',
        liveStatusName: null,
        expected: false,
        expectedReadCalls: 1,
        expectedLogParts: [
          'write-1',
          'https://github.com/acme/portal/issues/1',
          'Preparation',
          'null',
          'skipped',
        ],
      },
    ];

    for (const testCase of cases) {
      const log: string[] = [];
      const readLiveStatusName = jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue(testCase.liveStatusName);
      const guard = createLiveStatusReplayGuard({
        readLiveStatusName,
        log: (line) => log.push(line),
      });

      await expect(
        guard(
          queuedWrite({
            method: 'updateStatus',
            expectedStatusName: testCase.storedStatusName,
          }),
        ),
      ).resolves.toBe(testCase.expected);
      expect(readLiveStatusName).toHaveBeenCalledTimes(
        testCase.expectedReadCalls,
      );
      if (testCase.expectedLogParts.length === 0) expect(log).toEqual([]);
      else
        expect(
          testCase.expectedLogParts.every((part) => log[0]?.includes(part)),
        ).toBe(true);
    }
  });

  it('treats an absent owner-seen status like null when comparing with the live status', async () => {
    const cases: Array<{
      liveStatusName: string | null;
      expected: boolean;
    }> = [
      { liveStatusName: null, expected: true },
      { liveStatusName: 'Preparation', expected: false },
    ];

    for (const testCase of cases) {
      const readLiveStatusName = jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue(testCase.liveStatusName);
      const guard = createLiveStatusReplayGuard({
        readLiveStatusName,
        log: () => undefined,
      });
      const item = queuedWrite({ method: 'updateStatus' });
      delete item.expectedStatusName;

      await expect(guard(item)).resolves.toBe(testCase.expected);
      expect(readLiveStatusName).toHaveBeenCalledTimes(1);
    }
  });

  it('allows an explicitly null status when the live status is also null', async () => {
    const readLiveStatusName = jest
      .fn<Promise<string | null>, [string]>()
      .mockResolvedValue(null);
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName,
      log: () => undefined,
    });

    await expect(
      guard(
        queuedWrite({
          method: 'updateStatus',
          expectedStatusName: null,
        }),
      ),
    ).resolves.toBe(true);
    expect(readLiveStatusName).toHaveBeenCalledTimes(1);
  });

  it('skips an explicitly null status when the live status is non-null', async () => {
    const readLiveStatusName = jest
      .fn<Promise<string | null>, [string]>()
      .mockResolvedValue('todo');
    const log: string[] = [];
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName,
      log: (line) => log.push(line),
    });

    const item = queuedWrite({
      method: 'updateStatus',
      expectedStatusName: null,
    });
    const queue = inMemoryQueue([item]);
    const updateStatus = jest.fn<Promise<void>, unknown[]>();
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: (line) => log.push(line),
      shouldSend: guard,
    });

    expect(updateStatus).not.toHaveBeenCalled();
    expect(queue.list()).toEqual([]);
    expect(log[0]).toEqual(
      expect.stringMatching(
        /https:\/\/github\.com\/acme\/portal\/issues\/1.*expectedStatus=null.*liveStatus=todo.*skipped/,
      ),
    );
  });

  it('propagates the exact live-status read error', async () => {
    const error = new Error('status read failed');
    const readLiveStatusName = jest
      .fn<Promise<string | null>, [string]>()
      .mockRejectedValue(error);
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName,
      log: () => undefined,
    });

    await expect(
      guard(
        queuedWrite({
          method: 'updateStatus',
          expectedStatusName: 'Preparation',
        }),
      ),
    ).rejects.toBe(error);
  });

  it('allows non-status writes without reading or logging', async () => {
    for (const method of ['createComment', 'closeIssueByUrl']) {
      const readLiveStatusName = jest.fn<Promise<string | null>, [string]>();
      const log: string[] = [];
      const guard = createLiveStatusReplayGuard({
        readLiveStatusName,
        log: (line) => log.push(line),
      });

      await expect(guard(queuedWrite({ method }))).resolves.toBe(true);
      expect(readLiveStatusName).not.toHaveBeenCalled();
      expect(log).toEqual([]);
    }
  });
});

describe('runWithExpectedStatusName', () => {
  it('provides nested expected status names only within their contexts', async () => {
    expect(currentExpectedStatusName()).toBeNull();
    await runWithExpectedStatusName('Preparation', async () => {
      expect(currentExpectedStatusName()).toBe('Preparation');
      await runWithExpectedStatusName('Awaiting Workspace', async () => {
        expect(currentExpectedStatusName()).toBe('Awaiting Workspace');
      });
      expect(currentExpectedStatusName()).toBe('Preparation');
    });
    expect(currentExpectedStatusName()).toBeNull();
  });
});

describe('resendQueuedRateLimitWrites', () => {
  it('resends a queued status when the live status equals the stored status without commenting', async () => {
    const item = queuedWrite({
      method: 'updateStatus',
      expectedStatusName: 'Awaiting Workspace',
      args: ['status-target'],
    });
    const queue = inMemoryQueue([item]);
    const updateStatus = jest.fn<Promise<void>, unknown[]>();
    const createCommentByUrl = jest.fn<Promise<void>, unknown[]>();
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName: jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue('awaiting workspace'),
      resolveTarget: () => ({ updateStatus, createCommentByUrl }),
      log: () => undefined,
    });

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus, createCommentByUrl }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
      shouldSend: guard,
    });

    expect(updateStatus).toHaveBeenCalledWith('status-target');
    expect(createCommentByUrl).not.toHaveBeenCalled();
    expect(queue.list()).toEqual([]);
  });

  it('holds a queued status after the live status changes and comments once before removing it', async () => {
    const item = queuedWrite({
      method: 'updateStatus',
      expectedStatusName: 'Awaiting Workspace',
      enqueuedAt: '2026-10-25T00:00:00.000Z',
      args: ['status-target'],
    });
    const queue = inMemoryQueue([item]);
    const updateStatus = jest.fn<Promise<void>, unknown[]>();
    const createCommentByUrl = jest.fn<Promise<void>, unknown[]>();
    const log: string[] = [];
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName: jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue('Preparation'),
      resolveTarget: () => ({ updateStatus, createCommentByUrl }),
      log: (line) => log.push(line),
    });

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus, createCommentByUrl }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: (line) => log.push(line),
      shouldSend: guard,
    });

    expect(updateStatus).not.toHaveBeenCalled();
    expect(createCommentByUrl).toHaveBeenCalledTimes(1);
    expect(createCommentByUrl.mock.calls[0]).toEqual([
      item.tokenKey,
      expect.stringContaining('From: "Awaiting Workspace"'),
    ]);
    expect(createCommentByUrl.mock.calls[0]?.[1]).toEqual(
      expect.stringContaining('to: "status-target"'),
    );
    expect(createCommentByUrl.mock.calls[0]?.[1]).toEqual(
      expect.stringContaining(item.enqueuedAt),
    );
    expect(queue.list()).toEqual([]);
    expect(
      log.some(
        (line) =>
          line.includes(item.tokenKey) &&
          line.includes('expectedStatus=Awaiting Workspace') &&
          line.includes('liveStatus=Preparation'),
      ),
    ).toBe(true);
  });

  it('keeps a held status queued when its comment is rate limited', async () => {
    const item = queuedWrite({
      method: 'updateStatus',
      expectedStatusName: 'Awaiting Workspace',
      args: ['Preparation'],
    });
    const queue = inMemoryQueue([item]);
    const createCommentByUrl = jest.fn<Promise<void>, unknown[]>(() =>
      Promise.reject(
        new GitHubRateLimitError('comment limited', '2026-10-25T00:02:00.000Z'),
      ),
    );
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName: jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue('Preparation'),
      resolveTarget: () => ({ createCommentByUrl }),
      log: () => undefined,
    });

    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ createCommentByUrl }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
      shouldSend: guard,
    });

    expect(result.waitingUntil).toBe('2026-10-25T00:02:00.000Z');
    expect(queue.list()).toEqual([item]);
    expect(queue.list()[0]?.resendAttempts).toBe(item.resendAttempts);
    expect(queue.list()[0]?.rateLimitResetAt).toBe('2026-10-25T00:02:00.000Z');
  });

  it('counts a plain held-status comment failure and keeps the entry queued', async () => {
    const item = queuedWrite({
      method: 'updateStatus',
      expectedStatusName: 'Awaiting Workspace',
    });
    const queue = inMemoryQueue([item]);
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName: jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue('Preparation'),
      resolveTarget: () => ({
        createCommentByUrl: jest.fn<Promise<void>, unknown[]>(() =>
          Promise.reject(new Error('comment failed')),
        ),
      }),
      log: () => undefined,
    });

    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({
        createCommentByUrl: jest.fn<Promise<void>, unknown[]>(),
      }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
      shouldSend: guard,
    });

    expect(result.failed).toBe(1);
    expect(queue.list()[0]?.resendAttempts).toBe(1);
  });

  it('keeps a held status queued and logs the failure when the comment target is unavailable', async () => {
    const item = queuedWrite({
      method: 'updateStatus',
      expectedStatusName: 'Awaiting Workspace',
      args: ['Preparation'],
    });
    const queue = inMemoryQueue([item]);
    const updateStatus = jest.fn<Promise<void>, unknown[]>();
    const log: string[] = [];
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName: jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue('Preparation'),
      resolveTarget: () => ({ updateStatus }),
      log: (line) => log.push(line),
    });

    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: (line) => log.push(line),
      shouldSend: guard,
    });

    expect(result.failed).toBe(1);
    expect(updateStatus).not.toHaveBeenCalled();
    expect(queue.list()).toHaveLength(1);
    expect(queue.list()[0]?.resendAttempts).toBe(1);
    expect(
      log.some((line) =>
        line.includes('status hold comment target unavailable'),
      ),
    ).toBe(true);
  });

  it('words the held status comment by the owner-seen status form', async () => {
    const cases: Array<{
      expectedStatusName: string | null;
      expectedFrom: string;
    }> = [
      { expectedStatusName: null, expectedFrom: 'From: no status;' },
      {
        expectedStatusName: 'Awaiting Workspace',
        expectedFrom: 'From: "Awaiting Workspace";',
      },
    ];

    for (const testCase of cases) {
      const queue = inMemoryQueue([
        queuedWrite({
          method: 'updateStatus',
          expectedStatusName: testCase.expectedStatusName,
          args: ['Preparation'],
        }),
      ]);
      const createCommentByUrl = jest.fn<Promise<void>, unknown[]>();
      const guard = createLiveStatusReplayGuard({
        readLiveStatusName: jest
          .fn<Promise<string | null>, [string]>()
          .mockResolvedValue('Done'),
        resolveTarget: () => ({ createCommentByUrl }),
        log: () => undefined,
      });

      await resendQueuedRateLimitWrites({
        queue,
        resolveTarget: () => ({ createCommentByUrl }),
        now: () => new Date('2026-10-25T00:00:00.000Z'),
        log: () => undefined,
        shouldSend: guard,
      });

      expect(createCommentByUrl.mock.calls).toEqual([
        [
          'https://github.com/acme/portal/issues/1',
          testCase.expectedStatusName === null
            ? `The status change held because of the rate limit was not sent because no owner-seen status was recorded; live status: "Done". ${testCase.expectedFrom} to: "Preparation"; owner's action time: 2026-10-25T00:00:00.000Z.`
            : `The status change held because of the rate limit was not sent because the status had already changed. ${testCase.expectedFrom} to: "Preparation"; owner's action time: 2026-10-25T00:00:00.000Z.`,
        ],
      ]);
    }
  });

  it('sends an absent owner-seen status when the live status is null', async () => {
    const item = queuedWrite({
      method: 'updateStatus',
      args: ['Preparation'],
    });
    delete item.expectedStatusName;
    const queue = inMemoryQueue([item]);
    const updateStatus = jest.fn<Promise<void>, unknown[]>();
    const createCommentByUrl = jest.fn<Promise<void>, unknown[]>();
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName: jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue(null),
      resolveTarget: () => ({ updateStatus, createCommentByUrl }),
      log: () => undefined,
    });

    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus, createCommentByUrl }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
      shouldSend: guard,
    });

    expect(result).toEqual({ sent: 1, failed: 0, waitingUntil: null });
    expect(updateStatus).toHaveBeenCalledWith('Preparation');
    expect(createCommentByUrl).not.toHaveBeenCalled();
    expect(queue.list()).toEqual([]);
  });

  it('holds an absent owner-seen status with a comment when the live status is not null and removes it only after the comment is posted', async () => {
    const item = queuedWrite({
      method: 'updateStatus',
      args: ['Preparation'],
    });
    delete item.expectedStatusName;
    const queue = inMemoryQueue([item]);
    const updateStatus = jest.fn<Promise<void>, unknown[]>();
    const createCommentByUrl = jest.fn<Promise<void>, unknown[]>(() => {
      expect(queue.list()).toHaveLength(1);
      return Promise.resolve();
    });
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName: jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue('Awaiting Workspace'),
      resolveTarget: () => ({ updateStatus, createCommentByUrl }),
      log: () => undefined,
    });

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus, createCommentByUrl }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
      shouldSend: guard,
    });

    expect(updateStatus).not.toHaveBeenCalled();
    expect(createCommentByUrl).toHaveBeenCalledTimes(1);
    expect(createCommentByUrl.mock.calls[0]).toEqual([
      item.tokenKey,
      `The status change held because of the rate limit was not sent because no owner-seen status was recorded; live status: "Awaiting Workspace". From: no status; to: "Preparation"; owner's action time: ${item.enqueuedAt}.`,
    ]);
    expect(queue.list()).toEqual([]);
  });

  it('sends an explicitly null status when the live status is null', async () => {
    const item = queuedWrite({
      method: 'updateStatus',
      expectedStatusName: null,
    });
    const queue = inMemoryQueue([item]);
    const updateStatus = jest.fn<Promise<void>, unknown[]>();
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName: jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue(null),
      log: () => undefined,
    });

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
      shouldSend: guard,
    });

    expect(updateStatus).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
  });

  it('skips a replayed status write while sending other queued writes', async () => {
    const queue = inMemoryQueue([
      queuedWrite({
        id: 'status',
        method: 'updateStatus',
        expectedStatusName: 'Awaiting Workspace',
      }),
      queuedWrite({ id: 'comment', method: 'createComment' }),
    ]);
    const updateStatus = jest.fn<Promise<void>, unknown[]>();
    const createComment = jest.fn<Promise<void>, unknown[]>();
    const log: string[] = [];
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName: jest.fn<Promise<string | null>, [string]>(() =>
        Promise.resolve('Preparation'),
      ),
      log: (line) => log.push(line),
    });

    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus, createComment }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: (line) => log.push(line),
      shouldSend: guard,
    });

    expect(updateStatus).not.toHaveBeenCalled();
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
    expect(result).toEqual({ sent: 1, failed: 0, waitingUntil: null });
    expect(
      log.some((line) => line.includes('status') && line.includes('skipped')),
    ).toBe(true);
  });
});

describe('resolveQueuedWriteMethods', () => {
  it('binds methods, finds prototype methods, skips missing names, and rejects synchronous throws', async () => {
    class Target {
      value = 'target';

      read(suffix: string): string {
        return `${this.value}:${suffix}`;
      }

      fail(): never {
        throw new Error('synchronous failure');
      }
    }
    const target = new Target();
    const methods = resolveQueuedWriteMethods(target, [
      'read',
      'missing',
      'fail',
    ]);

    expect(Object.keys(methods)).toEqual(['read', 'fail']);
    await expect(methods.read('value')).resolves.toBe('target:value');
    await expect(methods.fail()).rejects.toThrow('synchronous failure');
  });
});

describe('createQueuedWriteTargetResolver', () => {
  it('resolves repository and project targets with their configured methods', () => {
    const repositoryTarget = {
      repositoryMethod: jest.fn(),
      projectMethod: jest.fn(),
    };
    const projectTarget = {
      projectMethod: jest.fn(),
      repositoryMethod: jest.fn(),
    };
    const resolveProjectTarget = jest.fn(() => projectTarget);
    const resolveRepositoryTarget = jest.fn(() => repositoryTarget);
    const resolveTarget = createQueuedWriteTargetResolver({
      resolveProjectTarget,
      resolveRepositoryTarget,
      projectMethodNames: ['projectMethod'],
      repositoryMethodNames: ['repositoryMethod'],
    });

    const cases = [
      {
        tokenKey: 'https://github.com/acme/portal/issues/178',
        expectedMethods: ['repositoryMethod'],
      },
      {
        tokenKey: 'https://github.com/orgs/acme/projects/18',
        expectedMethods: ['projectMethod'],
      },
    ];

    expect(
      cases.map(({ tokenKey }) => Object.keys(resolveTarget(tokenKey) ?? {})),
    ).toEqual(cases.map(({ expectedMethods }) => expectedMethods));
    expect(resolveRepositoryTarget).toHaveBeenCalledWith('acme', 'portal');
    expect(resolveProjectTarget).toHaveBeenCalledWith(
      'https://github.com/orgs/acme/projects/18',
    );
  });

  it('returns undefined for unroutable keys without calling a resolver', () => {
    const resolveProjectTarget = jest.fn(() => ({}));
    const resolveRepositoryTarget = jest.fn(() => ({}));
    const resolveTarget = createQueuedWriteTargetResolver({
      resolveProjectTarget,
      resolveRepositoryTarget,
      projectMethodNames: [],
      repositoryMethodNames: [],
    });

    const cases = ['https://github.com/projects/18', 'not-a-github-url'];

    expect(cases.map((tokenKey) => resolveTarget(tokenKey))).toEqual([
      undefined,
      undefined,
    ]);
    expect(resolveProjectTarget).not.toHaveBeenCalled();
    expect(resolveRepositoryTarget).not.toHaveBeenCalled();
  });

  it('returns undefined when a repository target cannot be resolved', () => {
    const resolveRepositoryTarget = jest.fn(() => undefined);
    const resolveTarget = createQueuedWriteTargetResolver({
      resolveProjectTarget: jest.fn(() => ({})),
      resolveRepositoryTarget,
      projectMethodNames: [],
      repositoryMethodNames: ['repositoryMethod'],
    });

    expect(
      resolveTarget('https://github.com/acme/portal/issues/178'),
    ).toBeUndefined();
    expect(resolveRepositoryTarget).toHaveBeenCalledWith('acme', 'portal');
  });
});
