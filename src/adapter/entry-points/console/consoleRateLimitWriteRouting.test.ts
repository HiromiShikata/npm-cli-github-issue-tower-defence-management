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

  it('skips an unrecorded status without reading live status', async () => {
    const readLiveStatusName = jest
      .fn<Promise<string | null>, [string]>()
      .mockResolvedValue(null);
    const log: string[] = [];
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName,
      log: (line) => log.push(line),
    });
    const item = queuedWrite({ method: 'updateStatus' });
    delete item.expectedStatusName;

    await expect(guard(item)).resolves.toBe(false);
    expect(readLiveStatusName).not.toHaveBeenCalled();
    expect(log).toHaveLength(1);
    expect(log[0]).toEqual(
      expect.stringMatching(/write-1.*skipped.*unrecorded/),
    );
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
