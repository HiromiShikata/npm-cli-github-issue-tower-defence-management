import {
  createLiveIssueReplayGuard,
  currentExpectedStatusName,
  currentOwnerSeen,
  routeQueuedWriteTokenKey,
  runWithExpectedStatusName,
  runWithOwnerSeen,
  replayFieldOfMethod,
} from './consoleRateLimitWriteRouting';
import {
  resendQueuedRateLimitWrites,
  type OwnerSeenIssueFields,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';

const queuedWrite = (
  overrides: Partial<RateLimitQueuedWrite> = {},
): RateLimitQueuedWrite => ({
  id: 'write-1',
  tokenKey: 'https://github.com/acme/portal/issues/1',
  method: 'createCommentByUrl',
  args: ['issue-1', 'body'],
  enqueuedAt: '2026-10-25T00:00:00.000Z',
  rateLimitResetAt: null,
  resendAttempts: 0,
  ...overrides,
});

const inMemoryQueue = (items: RateLimitQueuedWrite[]): RateLimitWriteQueue => {
  const stored = [...items];
  return {
    append: (item) => stored.push(item),
    list: () => [...stored],
    update: (item) => {
      const index = stored.findIndex(({ id }) => id === item.id);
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

const liveIssue = (overrides: Record<string, unknown> = {}) => ({
  status: 'Preparation',
  title: 'T1',
  body: 'B1',
  labels: ['bug', 'urgent'],
  state: 'OPEN',
  ...overrides,
});

type LiveIssue = ReturnType<typeof liveIssue>;
type ReplayTarget = Record<string, (...args: unknown[]) => Promise<unknown>>;

const ownerSeenForField = (
  field: keyof OwnerSeenIssueFields,
  value: unknown,
): OwnerSeenIssueFields => {
  if (field === 'nextActionHour') {
    return {
      nextActionHour:
        typeof value === 'number' || value === null ? value : null,
    };
  }
  if (field === 'dependedIssueUrls') {
    return {
      dependedIssueUrls:
        value === null ||
        (Array.isArray(value) &&
          value.every((entry) => typeof entry === 'string'))
          ? value
          : null,
    };
  }
  return {
    [field]: typeof value === 'string' || value === null ? value : null,
  };
};
const createLiveIssueReplayGuardTyped: (params: {
  readLiveIssue: (tokenKey: string) => Promise<LiveIssue | null>;
  resolveTarget?: (tokenKey: string) => ReplayTarget | undefined;
  log: (line: string) => void;
}) => (item: RateLimitQueuedWrite) => Promise<boolean> =
  createLiveIssueReplayGuard;

describe('routeQueuedWriteTokenKey', () => {
  it('routes repository and project token keys and rejects unsupported keys', () => {
    expect(
      routeQueuedWriteTokenKey('https://github.com/acme/portal/issues/178'),
    ).toEqual({ kind: 'repository', owner: 'acme', repo: 'portal' });
    expect(
      routeQueuedWriteTokenKey('https://github.com/orgs/acme/projects/18'),
    ).toEqual({ kind: 'project' });
    expect(routeQueuedWriteTokenKey('not-a-github-url')).toBeNull();
  });
});

describe('createLiveIssueReplayGuard', () => {
  it.each(['approvePullRequest', 'mergePullRequest'])(
    'does not replay %s when the pull request head changed and records an unsent operation comment',
    async (method) => {
      const createCommentByUrl = jest
        .fn<Promise<unknown>, unknown[]>()
        .mockResolvedValue(undefined);
      const item = queuedWrite({
        method,
        tokenKey: 'https://github.com/acme/portal/pull/1',
        args: ['https://github.com/acme/portal/pull/1', 'head-seen-by-owner'],
      });
      const guard = createLiveIssueReplayGuardTyped({
        readLiveIssue: jest
          .fn()
          .mockResolvedValue(
            Object.assign(liveIssue(), { headSha: 'head-added-later' }),
          ),
        resolveTarget: () => ({ createCommentByUrl }),
        log: () => undefined,
      });

      await expect(guard(item)).resolves.toBe(false);

      expect(createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(String(createCommentByUrl.mock.calls[0]?.[1])).toContain(
        'head-seen-by-owner',
      );
      expect(String(createCommentByUrl.mock.calls[0]?.[1])).toContain(
        item.enqueuedAt,
      );
    },
  );

  it.each(['approvePullRequest', 'mergePullRequest'])(
    'replays %s with the owner-seen pull request head when it is unchanged',
    async (method) => {
      const item = queuedWrite({
        method,
        tokenKey: 'https://github.com/acme/portal/pull/1',
        args: ['https://github.com/acme/portal/pull/1', 'head-seen-by-owner'],
      });
      const targetMethod = jest.fn().mockResolvedValue(undefined);
      const guard = createLiveIssueReplayGuardTyped({
        readLiveIssue: jest
          .fn()
          .mockResolvedValue(
            Object.assign(liveIssue(), { headSha: 'head-seen-by-owner' }),
          ),
        log: () => undefined,
      });

      await expect(
        resendQueuedRateLimitWrites({
          queue: inMemoryQueue([item]),
          resolveTarget: () => ({ [method]: targetMethod }),
          shouldSend: guard,
          now: () => new Date('2026-10-25T00:00:00.000Z'),
          log: () => undefined,
        }),
      ).resolves.toEqual({ sent: 1, failed: 0, waitingUntil: null });

      expect(targetMethod).toHaveBeenCalledWith(
        'https://github.com/acme/portal/pull/1',
        'head-seen-by-owner',
      );
    },
  );

  it('keeps the existing case-insensitive status guard behavior and reports a changed status', async () => {
    const cases = [
      { seen: 'Preparation', live: 'Preparation', expected: true },
      { seen: 'Preparation', live: 'preparation', expected: true },
      { seen: 'Awaiting Workspace', live: 'Preparation', expected: false },
      { seen: 'Preparation', live: null, expected: false },
    ];
    for (const testCase of cases) {
      const readLiveIssue = jest
        .fn()
        .mockResolvedValue(liveIssue({ status: testCase.live }));
      const log: string[] = [];
      const guard = createLiveIssueReplayGuardTyped({
        readLiveIssue,
        resolveTarget: () => ({
          createCommentByUrl: jest.fn().mockResolvedValue(undefined),
        }),
        log: (line) => log.push(line),
      });
      await expect(
        guard(
          queuedWrite({
            method: 'updateStatus',
            ownerSeen: { status: testCase.seen },
            args: ['Preparation'],
          }),
        ),
      ).resolves.toBe(testCase.expected);
      expect(readLiveIssue).toHaveBeenCalledTimes(1);
      if (!testCase.expected)
        expect(log[0]).toContain('skipped because changed');
    }
  });

  it('skips changed title, body, labels, close, and reopen writes with an unsent-operation comment', async () => {
    const cases = [
      {
        method: 'updateIssueTitle',
        field: 'title',
        seen: 'T1',
        live: 'T2',
        intended: 'T3',
      },
      {
        method: 'updateIssueBody',
        field: 'body',
        seen: 'B1',
        live: 'B2',
        intended: 'B3',
      },
      {
        method: 'updateLabels',
        field: 'labels',
        seen: ['bug'],
        live: ['urgent'],
        intended: ['feature'],
      },
      {
        method: 'closeIssueByUrl',
        field: 'state',
        seen: 'OPEN',
        live: 'CLOSED',
        intended: 'completed',
      },
      {
        method: 'reopenIssueByUrl',
        field: 'state',
        seen: 'CLOSED',
        live: 'OPEN',
        intended: 'reopened',
      },
    ] as const;
    for (const testCase of cases) {
      const createCommentByUrl = jest
        .fn<Promise<unknown>, unknown[]>()
        .mockResolvedValue(undefined);
      const guard = createLiveIssueReplayGuardTyped({
        readLiveIssue: jest
          .fn()
          .mockResolvedValue(liveIssue({ [testCase.field]: testCase.live })),
        resolveTarget: () => ({ createCommentByUrl }),
        log: () => undefined,
      });
      const item = queuedWrite({
        method: testCase.method,
        ownerSeen: { [testCase.field]: testCase.seen },
        args: [testCase.intended],
      });
      await expect(guard(item)).resolves.toBe(false);
      expect(createCommentByUrl).toHaveBeenCalledTimes(1);
      const comment = String(createCommentByUrl.mock.calls[0]?.[1]);
      expect(comment).toContain(testCase.method);
      expect(comment).toContain(String(testCase.seen));
      expect(comment).toContain(String(testCase.intended));
      expect(comment).toContain(item.enqueuedAt);
      expect(comment).toContain(
        'not sent because the item had already changed',
      );
    }
  });

  it.each([
    ['updateIssueTitle', 'title', 'T2', false],
    ['updateIssueTitle', 'title', null, true],
    ['updateIssueBody', 'body', 'B2', false],
    ['updateIssueBody', 'body', null, true],
  ] as const)(
    'compares a null owner-seen %s value with the live value %s before replay',
    async (method, field, live, expected) => {
      const createCommentByUrl = jest
        .fn<Promise<unknown>, unknown[]>()
        .mockResolvedValue(undefined);
      const readLiveIssue = jest
        .fn()
        .mockResolvedValue(liveIssue({ [field]: live }));
      const guard = createLiveIssueReplayGuardTyped({
        readLiveIssue,
        resolveTarget: () => ({ createCommentByUrl }),
        log: () => undefined,
      });

      await expect(
        guard(
          queuedWrite({
            method,
            ownerSeen: { [field]: null },
            args: [{}, 'intended-value'],
          }),
        ),
      ).resolves.toBe(expected);
      expect(readLiveIssue).toHaveBeenCalledTimes(1);
      if (expected === false) {
        expect(createCommentByUrl).toHaveBeenCalledTimes(1);
        expect(String(createCommentByUrl.mock.calls[0]?.[1])).toContain(method);
      } else {
        expect(createCommentByUrl).not.toHaveBeenCalled();
      }
    },
  );

  it('compares labels as an order-insensitive, case-sensitive set', async () => {
    const readLiveIssue = jest
      .fn()
      .mockResolvedValueOnce(liveIssue({ labels: ['urgent', 'bug'] }))
      .mockResolvedValueOnce(liveIssue({ labels: ['BUG', 'urgent'] }));
    const createCommentByUrl = jest
      .fn<Promise<unknown>, unknown[]>()
      .mockResolvedValue(undefined);
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue,
      resolveTarget: () => ({ createCommentByUrl }),
      log: () => undefined,
    });
    await expect(
      guard(
        queuedWrite({
          method: 'updateLabels',
          ownerSeen: { labels: ['bug', 'urgent'] },
          args: [['urgent', 'bug']],
        }),
      ),
    ).resolves.toBe(true);
    await expect(
      guard(
        queuedWrite({
          method: 'updateLabels',
          ownerSeen: { labels: ['bug', 'urgent'] },
          args: [['feature']],
        }),
      ),
    ).resolves.toBe(false);
    expect(createCommentByUrl).toHaveBeenCalledTimes(1);
  });

  it('sends mapped writes with an unknown owner-seen field without reading live state', async () => {
    const readLiveIssue = jest.fn();
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue,
      log: () => undefined,
    });
    await expect(
      guard(queuedWrite({ method: 'updateIssueTitle' })),
    ).resolves.toBe(true);
    expect(readLiveIssue).not.toHaveBeenCalled();
  });

  it('sends comment writes without reading live state', async () => {
    const readLiveIssue = jest.fn();
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue,
      log: () => undefined,
    });
    await expect(
      guard(
        queuedWrite({
          method: 'createCommentByUrl',
          ownerSeen: { title: 'changed' },
        }),
      ),
    ).resolves.toBe(true);
    expect(readLiveIssue).not.toHaveBeenCalled();
  });

  it('propagates live-read failures', async () => {
    const error = new Error('issue read failed');
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue: jest.fn().mockRejectedValue(error),
      log: () => undefined,
    });
    await expect(
      guard(
        queuedWrite({ method: 'updateIssueBody', ownerSeen: { body: 'B1' } }),
      ),
    ).rejects.toBe(error);
  });
});

describe('owner-seen execution context', () => {
  it('isolates expected status and owner-seen contexts', async () => {
    expect(currentExpectedStatusName()).toBeNull();
    expect(currentOwnerSeen()).toBeNull();
    await runWithExpectedStatusName('Preparation', async () => {
      await runWithOwnerSeen({ title: 'T1' }, async () => {
        expect(currentExpectedStatusName()).toBe('Preparation');
        expect(currentOwnerSeen()).toEqual({ title: 'T1' });
      });
    });
    expect(currentExpectedStatusName()).toBeNull();
    expect(currentOwnerSeen()).toBeNull();
  });
});

describe('resendQueuedRateLimitWrites with live replay guard', () => {
  it('resends queued writes in their original order after the reset time', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first', rateLimitResetAt: null }),
      queuedWrite({
        id: 'second',
        method: 'updateIssueBody',
        args: ['issue-2', 'body-2'],
        rateLimitResetAt: null,
      }),
    ]);
    const calls: string[] = [];

    await expect(
      resendQueuedRateLimitWrites({
        queue,
        resolveTarget: () => ({
          createCommentByUrl: async () => {
            calls.push('first');
          },
          updateIssueBody: async () => {
            calls.push('second');
          },
        }),
        now: () => new Date('2026-10-25T01:00:00.000Z'),
        log: () => undefined,
      }),
    ).resolves.toEqual({ sent: 2, failed: 0, waitingUntil: null });

    expect(calls).toEqual(['first', 'second']);
  });

  it('removes changed entries after commenting and logs the skip', async () => {
    const item = queuedWrite({
      method: 'updateIssueTitle',
      ownerSeen: { title: 'T1' },
      args: [{}, 'T2'],
    });
    const queue = inMemoryQueue([item]);
    const updateIssueTitle = jest.fn();
    const createCommentByUrl = jest.fn().mockResolvedValue(undefined);
    const log: string[] = [];
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue: jest.fn().mockResolvedValue(liveIssue({ title: 'live' })),
      resolveTarget: () => ({ createCommentByUrl }),
      log: (line) => log.push(line),
    });
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateIssueTitle, createCommentByUrl }),
      shouldSend: guard,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: (line) => log.push(line),
    });
    expect(result).toEqual({ sent: 0, failed: 0, waitingUntil: null });
    expect(updateIssueTitle).not.toHaveBeenCalled();
    expect(createCommentByUrl).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
    expect(
      log.some(
        (line) =>
          line.includes('[console-write-queue]') &&
          line.includes('skipped because changed'),
      ),
    ).toBe(true);
  });

  it('sends an unchanged write and logs success', async () => {
    const item = queuedWrite({
      method: 'updateIssueBody',
      ownerSeen: { body: 'B1' },
      args: [{}, 'B2'],
    });
    const queue = inMemoryQueue([item]);
    const updateIssueBody = jest.fn().mockResolvedValue(undefined);
    const log: string[] = [];
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue: jest.fn().mockResolvedValue(liveIssue()),
      log: (line) => log.push(line),
    });
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateIssueBody }),
      shouldSend: guard,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: (line) => log.push(line),
    });
    expect(updateIssueBody).toHaveBeenCalledWith({}, 'B2');
    expect(queue.list()).toEqual([]);
    expect(
      log.some(
        (line) =>
          line.includes('[console-write-queue]') && line.includes('success'),
      ),
    ).toBe(true);
  });

  it('keeps the entry queued when the changed-item comment is rate limited', async () => {
    const item = queuedWrite({
      method: 'updateStatus',
      ownerSeen: { status: 'OPEN' },
      args: ['DONE'],
    });
    const queue = inMemoryQueue([item]);
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue: jest
        .fn()
        .mockResolvedValue(liveIssue({ status: 'CLOSED' })),
      resolveTarget: () => ({
        createCommentByUrl: jest
          .fn()
          .mockRejectedValue(
            new GitHubRateLimitError('limited', '2026-10-25T00:02:00.000Z'),
          ),
      }),
      log: () => undefined,
    });
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({}),
      shouldSend: guard,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
    });
    expect(result.waitingUntil).toBe('2026-10-25T00:02:00.000Z');
    expect(queue.list()).toEqual([
      expect.objectContaining({ id: item.id, resendAttempts: 0 }),
    ]);
  });

  it('counts live-read failures and keeps the entry queued', async () => {
    const item = queuedWrite({
      method: 'updateIssueTitle',
      ownerSeen: { title: 'T1' },
    });
    const queue = inMemoryQueue([item]);
    const log: string[] = [];
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue: jest.fn().mockRejectedValue(new Error('read failed')),
      log: () => undefined,
    });
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({}),
      shouldSend: guard,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: (line) => log.push(line),
    });
    expect(result.failed).toBe(1);
    expect(queue.list()[0]?.resendAttempts).toBe(1);
    expect(log[0]).toContain('[console-write-queue]');
    expect(log[0]).toContain('failure');
  });
});

describe('operation-implied seen state for queued close and reopen', () => {
  it('skips a queued close when the item is now closed', async () => {
    const createCommentByUrl = jest.fn().mockResolvedValue(undefined);
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue: jest
        .fn()
        .mockResolvedValue(liveIssue({ state: 'CLOSED' })),
      resolveTarget: () => ({ createCommentByUrl }),
      log: () => undefined,
    });

    await expect(
      guard(queuedWrite({ method: 'closeIssueByUrl', args: ['completed'] })),
    ).resolves.toBe(false);
    expect(createCommentByUrl).toHaveBeenCalledTimes(1);
  });

  it('sends a queued close when the item is still open', async () => {
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue: jest.fn().mockResolvedValue(liveIssue({ state: 'OPEN' })),
      resolveTarget: () => ({ createCommentByUrl: jest.fn() }),
      log: () => undefined,
    });

    await expect(
      guard(queuedWrite({ method: 'closeIssueByUrl', args: ['completed'] })),
    ).resolves.toBe(true);
  });

  it('skips a queued reopen when the item is now open', async () => {
    const createCommentByUrl = jest.fn().mockResolvedValue(undefined);
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue: jest.fn().mockResolvedValue(liveIssue({ state: 'OPEN' })),
      resolveTarget: () => ({ createCommentByUrl }),
      log: () => undefined,
    });

    await expect(
      guard(queuedWrite({ method: 'reopenIssueByUrl', args: [] })),
    ).resolves.toBe(false);
    expect(createCommentByUrl).toHaveBeenCalledTimes(1);
  });

  it('sends a queued reopen when the item is still closed', async () => {
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue: jest
        .fn()
        .mockResolvedValue(liveIssue({ state: 'CLOSED' })),
      resolveTarget: () => ({ createCommentByUrl: jest.fn() }),
      log: () => undefined,
    });

    await expect(
      guard(queuedWrite({ method: 'reopenIssueByUrl', args: [] })),
    ).resolves.toBe(true);
  });
});

describe('live read receives the queued item', () => {
  it('passes the queued item to readLiveIssue so a status can be read from its own board', async () => {
    const readLiveIssue = jest
      .fn()
      .mockResolvedValue(liveIssue({ status: 'Preparation' }));
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue,
      resolveTarget: () => ({ createCommentByUrl: jest.fn() }),
      log: () => undefined,
    });
    const item = queuedWrite({
      method: 'updateStatus',
      ownerSeen: { status: 'Preparation' },
      args: ['Done'],
    });

    await expect(guard(item)).resolves.toBe(true);
    expect(readLiveIssue).toHaveBeenCalledWith(item.tokenKey, item);
  });
});

describe('a known-null owner-seen status is still compared', () => {
  it('skips a queued status seen as null when the item now has a status', async () => {
    const createCommentByUrl = jest.fn().mockResolvedValue(undefined);
    const guard = createLiveIssueReplayGuardTyped({
      readLiveIssue: jest
        .fn()
        .mockResolvedValue(liveIssue({ status: 'In Progress' })),
      resolveTarget: () => ({ createCommentByUrl }),
      log: () => undefined,
    });

    await expect(
      guard(
        queuedWrite({
          method: 'updateStatus',
          ownerSeen: { status: null },
          args: ['Done'],
        }),
      ),
    ).resolves.toBe(false);
    expect(createCommentByUrl).toHaveBeenCalledTimes(1);
  });
});

describe('project-field replay guards', () => {
  const projectMethods = [
    'updateStory',
    'updateNextActionDate',
    'updateNextActionHour',
    'setIssueAgentField',
    'setDependedIssueUrl',
    'replaceDependedIssueUrlField',
    'clearProjectField',
  ];

  it('maps every project-field write to a replay field', () => {
    for (const method of projectMethods) {
      expect(replayFieldOfMethod[method]).toBeDefined();
    }
  });

  it.each([
    ['updateStory', 'story', 'story-a', 'story-b'],
    ['updateNextActionDate', 'nextActionDate', '2026-10-25', '2026-10-26'],
    ['updateNextActionHour', 'nextActionHour', 9, 10],
    ['setIssueAgentField', 'agentOptionId', 'agent-a', 'agent-b'],
    [
      'setDependedIssueUrl',
      'dependedIssueUrls',
      ['https://github.com/a/r/issues/1'],
      ['https://github.com/a/r/issues/2'],
    ],
    [
      'replaceDependedIssueUrlField',
      'dependedIssueUrls',
      ['https://github.com/a/r/issues/1'],
      ['https://github.com/a/r/issues/2'],
    ],
    ['clearProjectField', 'nextActionDate', '2026-10-25', null],
  ] as const)(
    'skips changed %s project-field writes and comments',
    async (method, field, seen, live) => {
      const createCommentByUrl = jest
        .fn<Promise<unknown>, unknown[]>()
        .mockResolvedValue(undefined);
      const guard = createLiveIssueReplayGuard({
        readLiveIssue: jest.fn().mockResolvedValue({ [field]: live }),
        resolveTarget: () => ({ createCommentByUrl }),
        log: () => undefined,
      });
      const item = queuedWrite({
        method,
        ownerSeen: ownerSeenForField(field, seen),
        args: ['intended-value'],
      });

      await expect(guard(item)).resolves.toBe(false);
      expect(createCommentByUrl).toHaveBeenCalledTimes(1);
      const commentBody = String(createCommentByUrl.mock.calls[0]?.[1]);
      expect(commentBody).toContain(method);
      expect(commentBody).toContain(item.enqueuedAt);
    },
  );

  it.each([
    ['updateStory', 'story'],
    ['updateNextActionDate', 'nextActionDate'],
    ['updateNextActionHour', 'nextActionHour'],
    ['setIssueAgentField', 'agentOptionId'],
    ['setDependedIssueUrl', 'dependedIssueUrls'],
    ['replaceDependedIssueUrlField', 'dependedIssueUrls'],
    ['clearProjectField', 'nextActionDate'],
  ] as const)(
    'treats unknown %s owner-seen value as null, rather than replaying blindly',
    async (method, field) => {
      const target = jest.fn().mockResolvedValue(undefined);
      const guard = createLiveIssueReplayGuard({
        readLiveIssue: jest.fn().mockResolvedValue({ [field]: null }),
        resolveTarget: () => ({
          createCommentByUrl: jest.fn().mockResolvedValue(undefined),
        }),
        log: () => undefined,
      });
      const item = queuedWrite({ method, args: ['intended-value'] });

      await expect(guard(item)).resolves.toBe(true);
      expect(target).not.toHaveBeenCalled();
    },
  );
});

describe('changed-item comment time', () => {
  const queuedWriteForPressTime = (
    overrides: Partial<RateLimitQueuedWrite>,
  ): RateLimitQueuedWrite => ({
    id: 'write-press-time',
    tokenKey: 'https://github.com/acme/portal/issues/1',
    method: 'replaceDependedIssueUrlField',
    args: ['intended-value'],
    enqueuedAt: '2026-10-25T00:00:05.000Z',
    rateLimitResetAt: null,
    resendAttempts: 0,
    ownerSeen: ownerSeenForField('dependedIssueUrls', [
      'https://github.com/a/r/issues/1',
    ]),
    ...overrides,
  });

  const guardFor = (createCommentByUrl: jest.Mock) =>
    createLiveIssueReplayGuard({
      readLiveIssue: jest.fn().mockResolvedValue({
        dependedIssueUrls: ['https://github.com/a/r/issues/2'],
      }),
      resolveTarget: () => ({ createCommentByUrl }),
      log: () => undefined,
    });

  it('comments the button press time and not the refusal time', async () => {
    const createCommentByUrl = jest
      .fn<Promise<unknown>, unknown[]>()
      .mockResolvedValue(undefined);
    const item = queuedWriteForPressTime({
      pressedAt: '2026-10-25T00:00:01.234Z',
      acceptedAt: '2026-10-25T00:00:02.000Z',
    });

    await expect(guardFor(createCommentByUrl)(item)).resolves.toBe(false);
    const commentBody = String(createCommentByUrl.mock.calls[0]?.[1]);
    expect(commentBody).toContain(
      "owner's action time: 2026-10-25T00:00:01.234Z",
    );
    expect(commentBody).not.toContain(item.enqueuedAt);
  });

  it('comments the server receipt time when the write has no press time', async () => {
    const createCommentByUrl = jest
      .fn<Promise<unknown>, unknown[]>()
      .mockResolvedValue(undefined);
    const item = queuedWriteForPressTime({
      acceptedAt: '2026-10-25T00:00:02.000Z',
    });

    await expect(guardFor(createCommentByUrl)(item)).resolves.toBe(false);
    const commentBody = String(createCommentByUrl.mock.calls[0]?.[1]);
    expect(commentBody).toContain(
      "owner's action time: 2026-10-25T00:00:02.000Z",
    );
  });
});
