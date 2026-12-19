import {
  createQueuedWriteTargetResolver,
  createLiveStatusReplayGuard,
  resolveQueuedWriteMethods,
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
  it('allows only updateStatus entries whose live status is not Preparation', async () => {
    const cases: Array<{
      method: string;
      liveStatusName: string | null;
      expected: boolean;
      expectedReadCalls: number;
    }> = [
      {
        method: 'updateStatus',
        liveStatusName: 'Preparation',
        expected: false,
        expectedReadCalls: 1,
      },
      {
        method: 'updateStatus',
        liveStatusName: 'In Progress',
        expected: true,
        expectedReadCalls: 1,
      },
      {
        method: 'updateStatus',
        liveStatusName: null,
        expected: true,
        expectedReadCalls: 1,
      },
      {
        method: 'createComment',
        liveStatusName: 'Preparation',
        expected: true,
        expectedReadCalls: 0,
      },
      {
        method: 'closeIssueByUrl',
        liveStatusName: 'Preparation',
        expected: true,
        expectedReadCalls: 0,
      },
    ];

    for (const testCase of cases) {
      const readLiveStatusName = jest
        .fn<Promise<string | null>, [string]>()
        .mockResolvedValue(testCase.liveStatusName);
      const guard = createLiveStatusReplayGuard({
        readLiveStatusName,
        preparationStatusName: 'Preparation',
      });

      await expect(
        guard(queuedWrite({ method: testCase.method })),
      ).resolves.toBe(testCase.expected);
      expect(readLiveStatusName).toHaveBeenCalledTimes(
        testCase.expectedReadCalls,
      );
    }
  });

  it('propagates the exact live-status read error', async () => {
    const error = new Error('status read failed');
    const readLiveStatusName = jest
      .fn<Promise<string | null>, [string]>()
      .mockRejectedValue(error);
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName,
      preparationStatusName: 'Preparation',
    });

    await expect(guard(queuedWrite({ method: 'updateStatus' }))).rejects.toBe(
      error,
    );
  });

  it('skips a replayed status write while sending other queued writes', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'status', method: 'updateStatus' }),
      queuedWrite({ id: 'comment', method: 'createComment' }),
    ]);
    const updateStatus = jest.fn<Promise<void>, unknown[]>();
    const createComment = jest.fn<Promise<void>, unknown[]>();
    const guard = createLiveStatusReplayGuard({
      readLiveStatusName: jest.fn<Promise<string | null>, [string]>(() =>
        Promise.resolve('Preparation'),
      ),
      preparationStatusName: 'Preparation',
    });

    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus, createComment }),
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
      shouldSend: guard,
    });

    expect(updateStatus).not.toHaveBeenCalled();
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
    expect(result).toEqual({ sent: 1, failed: 0, waitingUntil: null });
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
