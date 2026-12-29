import {
  CONSOLE_NEVER_QUEUED_WRITE_METHODS,
  CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
  CONSOLE_RATE_LIMIT_WRITE_METHODS,
} from './consoleRateLimitWriteMethods';
import { HTTPError } from 'ky';
import {
  resendQueuedRateLimitWrites,
  wrapWithRateLimitWriteQueue,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  runWithExpectedStatusName,
  runWithOwnerSeen,
} from './consoleRateLimitWriteRouting';

const inMemoryQueue = (): RateLimitWriteQueue => {
  const items: RateLimitQueuedWrite[] = [];
  return {
    append: (item) => items.push(item),
    list: () => [...items],
    update: () => undefined,
    remove: (id) => {
      const index = items.findIndex((item) => item.id === id);
      if (index >= 0) items.splice(index, 1);
    },
    deadLetter: (id) => {
      const index = items.findIndex((item) => item.id === id);
      if (index >= 0) items.splice(index, 1);
    },
  };
};

const buildKyHttpError = (
  status: number,
  headers: Record<string, string> = {},
  body = '',
): HTTPError => {
  const response = new Response(body, { status, headers });
  const request = new Request('https://api.github.com/repos/o/r/issues/1');
  const normalizedOptions: ConstructorParameters<typeof HTTPError>[2] = {
    method: 'get',
    headers: new Headers(),
    retry: {
      limit: 0,
      methods: [],
      statusCodes: [],
      afterStatusCodes: [],
      maxRetryAfter: Number.POSITIVE_INFINITY,
      backoffLimit: Number.POSITIVE_INFINITY,
      delay: () => 0,
      jitter: false,
      retryOnTimeout: false,
    },
    prefix: '',
    onDownloadProgress: undefined,
    onUploadProgress: undefined,
    context: {},
  };
  return new HTTPError(response, request, normalizedOptions);
};

const allRateLimitMethods = [
  ...CONSOLE_RATE_LIMIT_WRITE_METHODS,
  ...CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
  'updateIssueCommentBody',
];

const ownerSeen = {
  headSha: 'head-1',
  title: 'T1',
  body: 'B1',
  labels: ['bug'],
  assignees: ['alice'],
  commentBody: 'comment body',
  state: 'OPEN',
  story: 'story-a',
  nextActionDate: '2026-10-25',
  nextActionHour: 9,
  agentOptionId: 'agent-a',
  dependedIssueUrls: ['https://github.com/a/r/issues/1'],
  commentIds: ['comment-1'],
};

const invokeWithWriteContext = async <T>(
  methodName: string,
  operation: () => Promise<T>,
): Promise<T> => {
  if (methodName === 'updateStatus') {
    return runWithExpectedStatusName('Preparation', operation);
  }
  return runWithOwnerSeen(ownerSeen, operation);
};

describe('console rate-limit write method lists', () => {
  it('contains exactly the methods that must never be queued', () => {
    expect(CONSOLE_NEVER_QUEUED_WRITE_METHODS).toEqual([]);
  });

  it('queues the six console writes that can be retried after the owner-token reset', () => {
    const methods = [
      'approvePullRequest',
      'mergePullRequest',
      'requestChangesWithInlineComment',
      'closePullRequest',
      'updateBranch',
      'deleteAllCommentsByUrl',
    ];
    for (const methodName of methods) {
      expect(CONSOLE_RATE_LIMIT_WRITE_METHODS).toContain(methodName);
      expect(CONSOLE_NEVER_QUEUED_WRITE_METHODS).not.toContain(methodName);
    }
  });

  it('excludes never-queued methods and keeps the supported repository writes', () => {
    const neverQueued = new Set(CONSOLE_NEVER_QUEUED_WRITE_METHODS);
    expect(
      [
        ...CONSOLE_RATE_LIMIT_WRITE_METHODS,
        ...CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
      ].some((methodName) => neverQueued.has(methodName)),
    ).toBe(false);
    expect(CONSOLE_RATE_LIMIT_WRITE_METHODS).toEqual(
      expect.arrayContaining([
        'createComment',
        'createCommentByUrl',
        'updateStatus',
        'createNewIssue',
        'updateIssueTitle',
        'updateIssueBody',
        'updateLabels',
        'removeLabel',
        'closeIssueByUrl',
        'reopenIssueByUrl',
      ]),
    );
  });

  it('declares updateIssueCommentBody as a rate-limit write', () => {
    expect(CONSOLE_RATE_LIMIT_WRITE_METHODS).toContain(
      'updateIssueCommentBody',
    );
  });
});

describe('raw REST rate-limit responses', () => {
  it.each([
    {
      methodName: 'updateStoryOptionColor',
      methodNames: CONSOLE_RATE_LIMIT_WRITE_METHODS,
      error: buildKyHttpError(
        403,
        {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1792886460',
        },
        'API rate limit exceeded',
      ),
      expectedResetAt: '2026-10-25T00:01:00.000Z',
    },
    {
      methodName: 'updateIssue',
      methodNames: CONSOLE_RATE_LIMIT_WRITE_METHODS,
      error: buildKyHttpError(
        403,
        {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1792886460',
        },
        'API rate limit exceeded',
      ),
      expectedResetAt: '2026-10-25T00:01:00.000Z',
    },
    {
      methodName: 'updateStoryList',
      methodNames: CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
      error: buildKyHttpError(
        403,
        {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1792886460',
        },
        'API rate limit exceeded',
      ),
      expectedResetAt: '2026-10-25T00:01:00.000Z',
    },
    {
      methodName: 'updateStoryOptionColor',
      methodNames: CONSOLE_RATE_LIMIT_WRITE_METHODS,
      error: buildKyHttpError(403, { 'retry-after': '60' }),
      expectedResetAt: '2026-10-25T00:01:00.000Z',
    },
    {
      methodName: 'updateIssue',
      methodNames: CONSOLE_RATE_LIMIT_WRITE_METHODS,
      error: buildKyHttpError(403, { 'retry-after': '60' }),
      expectedResetAt: '2026-10-25T00:01:00.000Z',
    },
    {
      methodName: 'updateStoryList',
      methodNames: CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
      error: buildKyHttpError(403, { 'retry-after': '60' }),
      expectedResetAt: '2026-10-25T00:01:00.000Z',
    },
  ])(
    'queues $methodName for a rate-limited REST response',
    async ({ methodName, methodNames, error, expectedResetAt }) => {
      const queue = inMemoryQueue();
      const target = {
        [methodName]: jest.fn().mockRejectedValue(error),
      };
      const wrapped = wrapWithRateLimitWriteQueue({
        target,
        methodNames,
        tokenKey: 'https://github.com/acme/portal/issues/1',
        queue,
        now: () => new Date('2026-10-25T00:00:00.000Z'),
        log: () => undefined,
      });
      const callWrapped: Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      > = wrapped;
      const operation = () => callWrapped[methodName]('issue-1', 'value');

      const result: unknown =
        methodName === 'updateIssue'
          ? await invokeWithWriteContext(methodName, operation)
          : await operation();

      const expectedResult: Record<string, unknown> = {
        ok: true,
        queued: true,
        queueEntryId: expect.any(String),
      };
      expect(result).toEqual(expectedResult);
      expect(queue.list()).toEqual([
        expect.objectContaining({
          method: methodName,
          rateLimitResetAt: expectedResetAt,
        }),
      ]);
    },
  );

  it('queues every console rate-limit write on a primary rate limit', async () => {
    for (const methodName of allRateLimitMethods) {
      const queue = inMemoryQueue();
      const error = buildKyHttpError(
        403,
        { 'x-ratelimit-remaining': '0' },
        'API rate limit exceeded',
      );
      const target = {
        [methodName]: jest.fn().mockRejectedValue(error),
      };
      const wrapped = wrapWithRateLimitWriteQueue({
        target,
        methodNames: allRateLimitMethods,
        tokenKey: 'https://github.com/acme/portal/issues/1',
        queue,
        now: () => new Date('2026-10-25T00:00:00.000Z'),
        log: () => undefined,
      });
      const callWrapped: Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      > = wrapped;

      const result: unknown = await invokeWithWriteContext(methodName, () =>
        callWrapped[methodName]('issue-1', 'value'),
      );

      expect(result).toEqual({
        ok: true,
        queued: true,
        queueEntryId: queue.list()[0]?.id,
      });
      expect(queue.list()).toEqual([
        expect.objectContaining({ method: methodName }),
      ]);
    }
  });

  it('queues every console rate-limit write on a secondary rate limit', async () => {
    const cases = [
      {
        status: 403,
        headers: { 'retry-after': '60' },
        body: 'secondary rate limit',
      },
      {
        status: 429,
        headers: { 'retry-after': '60' },
        body: 'secondary rate limit',
      },
    ];
    for (const testCase of cases) {
      for (const methodName of allRateLimitMethods) {
        const queue = inMemoryQueue();
        const error = buildKyHttpError(
          testCase.status,
          testCase.headers,
          testCase.body,
        );
        const target = {
          [methodName]: jest.fn().mockRejectedValue(error),
        };
        const wrapped = wrapWithRateLimitWriteQueue({
          target,
          methodNames: allRateLimitMethods,
          tokenKey: 'https://github.com/acme/portal/issues/1',
          queue,
          now: () => new Date('2026-10-25T00:00:00.000Z'),
          log: () => undefined,
        });
        const callWrapped: Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        > = wrapped;

        const result: unknown = await invokeWithWriteContext(methodName, () =>
          callWrapped[methodName]('issue-1', 'value'),
        );

        expect(result).toEqual(
          expect.objectContaining({ ok: true, queued: true }),
        );
        expect(queue.list()[0]?.rateLimitResetAt).toBe(
          '2026-10-25T00:01:00.000Z',
        );
      }
    }
  });

  it('does not queue non-rate-limit REST errors and rethrows the same error', async () => {
    const cases = [
      buildKyHttpError(403, {}, 'forbidden'),
      buildKyHttpError(404, {}, 'not found'),
      buildKyHttpError(422, {}, 'validation failed'),
    ];
    for (const error of cases) {
      for (const methodName of allRateLimitMethods) {
        const queue = inMemoryQueue();
        const target = {
          [methodName]: jest.fn().mockRejectedValue(error),
        };
        const wrapped = wrapWithRateLimitWriteQueue({
          target,
          methodNames: allRateLimitMethods,
          tokenKey: 'https://github.com/acme/portal/issues/1',
          queue,
          now: () => new Date('2026-10-25T00:00:00.000Z'),
          log: () => undefined,
        });
        const callWrapped: Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        > = wrapped;

        await expect(
          invokeWithWriteContext(methodName, () =>
            callWrapped[methodName]('issue-1', 'value'),
          ),
        ).rejects.toBe(error);
        expect(queue.list()).toEqual([]);
      }
    }
  });
});

describe('retryable console writes', () => {
  it('captures the comments present at enqueue time for a queued comment deletion', async () => {
    const queue = inMemoryQueue();
    const error = new GitHubRateLimitError(
      'exhausted',
      '2026-10-25T01:00:00.000Z',
    );
    const target = {
      deleteAllCommentsByUrl: jest.fn().mockRejectedValue(error),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: CONSOLE_RATE_LIMIT_WRITE_METHODS,
      tokenKey: 'https://github.com/acme/portal/issues/1',
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
    });

    await runWithOwnerSeen(
      { commentIds: ['comment-1', 'comment-2'] },
      async () => {
        await expect(
          wrapped.deleteAllCommentsByUrl(
            'https://github.com/acme/portal/issues/1',
          ),
        ).resolves.toEqual(expect.objectContaining({ queued: true }));
      },
    );

    expect(queue.list()[0]?.args).toEqual([
      'https://github.com/acme/portal/issues/1',
      ['comment-1', 'comment-2'],
    ]);
  });

  it.each([
    'approvePullRequest',
    'mergePullRequest',
    'requestChangesWithInlineComment',
    'closePullRequest',
    'updateBranch',
    'deleteAllCommentsByUrl',
  ])('queues and resends a rate-limited %s call', async (methodName) => {
    const queue = inMemoryQueue();
    const error = new GitHubRateLimitError(
      'exhausted',
      '2026-10-25T01:00:00.000Z',
    );
    const target: Record<string, (argument: string) => Promise<unknown>> = {
      [methodName]: jest
        .fn<Promise<unknown>, [string]>()
        .mockRejectedValue(error),
    };
    const queued = wrapWithRateLimitWriteQueue({
      target,
      methodNames: CONSOLE_RATE_LIMIT_WRITE_METHODS,
      tokenKey: 'https://github.com/acme/portal/issues/1',
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
    });
    const ownerSeenContext =
      methodName === 'requestChangesWithInlineComment'
        ? { headSha: ownerSeen.headSha }
        : {};
    const wrapped: Record<string, (argument: string) => Promise<unknown>> = {
      [methodName]: (argument) =>
        runWithOwnerSeen(ownerSeenContext, async () =>
          queued[methodName](argument),
        ),
    };
    await expect(wrapped[methodName]('first')).resolves.toEqual(
      expect.objectContaining({ ok: true, queued: true }),
    );
    const resendTarget = {
      [methodName]: jest.fn().mockResolvedValue(undefined),
    };
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => resendTarget,
      now: () => new Date('2026-10-25T01:00:00.000Z'),
      log: () => undefined,
    });
    expect(resendTarget[methodName]).toHaveBeenCalledWith('first');
    expect(queue.list()).toEqual([]);
  });

  it('rethrows a rate-limited requestChangesWithInlineComment call without headSha', async () => {
    const queue = inMemoryQueue();
    const error = new GitHubRateLimitError(
      'exhausted',
      '2026-10-25T01:00:00.000Z',
    );
    const target: Record<string, (argument: string) => Promise<unknown>> = {
      requestChangesWithInlineComment: jest
        .fn<Promise<unknown>, [string]>()
        .mockRejectedValue(error),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: CONSOLE_RATE_LIMIT_WRITE_METHODS,
      tokenKey: 'https://github.com/acme/portal/issues/1',
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
    });

    await expect(
      runWithOwnerSeen({ title: ownerSeen.title }, () =>
        wrapped.requestChangesWithInlineComment('first'),
      ),
    ).rejects.toBe(error);
    expect(queue.list()).toEqual([]);
  });
});

describe('project-field rate-limit writes', () => {
  const projectMethods = [
    'updateStory',
    'updateNextActionDate',
    'updateNextActionHour',
    'setIssueAgentField',
    'setDependedIssueUrl',
    'replaceDependedIssueUrlField',
    'clearProjectField',
    'updateStoryList',
    'updateMaxPreparingIssuesCount',
  ];

  it('queues every project-field write used by the console', () => {
    expect(CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS).toEqual(projectMethods);
  });

  it.each(projectMethods)(
    'queues a rate-limited %s call',
    async (methodName) => {
      const queue = inMemoryQueue();
      const error = new GitHubRateLimitError(
        'exhausted',
        '2026-10-25T01:00:00.000Z',
      );
      const target = {
        [methodName]: jest.fn().mockRejectedValue(error),
      };
      const wrapped = wrapWithRateLimitWriteQueue({
        target,
        methodNames: CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
        tokenKey: 'https://github.com/orgs/acme/projects/18',
        queue,
        now: () => new Date('2026-10-25T00:00:00.000Z'),
        log: () => undefined,
      });
      const callWrapped: Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      > = wrapped;

      const result: unknown = await callWrapped[methodName](
        'project-item',
        'new-value',
      );

      expect(result).toEqual(
        expect.objectContaining({ ok: true, queued: true }),
      );
      expect(queue.list()).toEqual([
        expect.objectContaining({
          method: methodName,
          args: ['project-item', 'new-value'],
          tokenKey: 'https://github.com/orgs/acme/projects/18',
        }),
      ]);
    },
  );

  it('persists the count seen by the console with a queued project settings write', async () => {
    const queue = inMemoryQueue();
    const target = {
      updateMaxPreparingIssuesCount: jest
        .fn()
        .mockRejectedValue(
          new GitHubRateLimitError('exhausted', '2026-10-25T01:00:00.000Z'),
        ),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
      tokenKey: 'https://github.com/orgs/acme/projects/18',
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
    });
    const project = {
      id: 'project-1',
      url: 'https://github.com/orgs/acme/projects/18',
    };

    await runWithOwnerSeen({ maxPreparingIssuesCount: 4 }, async () => {
      await expect(
        wrapped.updateMaxPreparingIssuesCount(project, 8),
      ).resolves.toEqual(expect.objectContaining({ ok: true, queued: true }));
    });

    expect(queue.list()[0]).toEqual(
      expect.objectContaining({
        method: 'updateMaxPreparingIssuesCount',
        args: [project, 8],
        ownerSeen: { maxPreparingIssuesCount: 4 },
      }),
    );
  });

  it('replays a queued project settings write exactly once after the reset', async () => {
    const queue = inMemoryQueue();
    const project = {
      id: 'project-1',
      url: 'https://github.com/orgs/acme/projects/18',
    };
    const target = {
      updateMaxPreparingIssuesCount: jest
        .fn()
        .mockRejectedValue(
          new GitHubRateLimitError('exhausted', '2026-10-25T01:00:00.000Z'),
        ),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
      tokenKey: project.url,
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
    });

    await runWithOwnerSeen({ maxPreparingIssuesCount: null }, async () => {
      await wrapped.updateMaxPreparingIssuesCount(project, 8);
    });

    const resendTarget = {
      updateMaxPreparingIssuesCount: jest.fn().mockResolvedValue(undefined),
    };
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => resendTarget,
      now: () => new Date('2026-10-25T01:00:00.000Z'),
      log: () => undefined,
    });
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => resendTarget,
      now: () => new Date('2026-10-25T01:00:00.000Z'),
      log: () => undefined,
    });

    expect(resendTarget.updateMaxPreparingIssuesCount).toHaveBeenCalledTimes(1);
    expect(resendTarget.updateMaxPreparingIssuesCount).toHaveBeenCalledWith(
      project,
      8,
    );
    expect(queue.list()).toEqual([]);
  });
});

describe('story list rate-limit replay', () => {
  it('replays updateStoryList once after the reset time and removes the queue entry', async () => {
    const queue = inMemoryQueue();
    const error = new GitHubRateLimitError(
      'exhausted',
      '2026-10-25T01:00:00.000Z',
    );
    const target = {
      updateStoryList: jest.fn().mockRejectedValue(error),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
      tokenKey: 'https://github.com/orgs/acme/projects/18',
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
    });
    const callWrapped: Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    > = wrapped;
    const originalArguments = ['project-item', ['story-a', 'story-b']];

    await expect(
      callWrapped.updateStoryList(...originalArguments),
    ).resolves.toEqual(expect.objectContaining({ ok: true, queued: true }));

    const resendTarget = {
      updateStoryList: jest.fn().mockResolvedValue(undefined),
    };
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => resendTarget,
      now: () => new Date('2026-10-25T01:00:00.000Z'),
      log: () => undefined,
    });
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => resendTarget,
      now: () => new Date('2026-10-25T01:00:00.000Z'),
      log: () => undefined,
    });

    expect(resendTarget.updateStoryList).toHaveBeenCalledTimes(1);
    expect(resendTarget.updateStoryList).toHaveBeenCalledWith(
      ...originalArguments,
    );
    expect(queue.list()).toEqual([]);
  });
});

describe('all other console writes', () => {
  it.each([
    'updateAssigneeList',
    'updateComment',
    'addIssueToProject',
    'removeIssueFromProject',
  ])('queues and resends a rate-limited %s call', async (methodName) => {
    const queue = inMemoryQueue();
    const methodNames = [
      ...CONSOLE_RATE_LIMIT_WRITE_METHODS,
      ...CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
    ];
    expect(methodNames).toContain(methodName);
    const error = new GitHubRateLimitError(
      'exhausted',
      '2026-10-25T00:00:00.000Z',
    );
    const target = {
      [methodName]: jest.fn().mockRejectedValue(error),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames,
      tokenKey: 'https://github.com/acme/portal/issues/1',
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
      currentOwnerSeen: () => ({ assignees: ['alice'] }),
    });
    await expect(wrapped[methodName]('first')).resolves.toEqual(
      expect.objectContaining({ ok: true, queued: true }),
    );
    const resendTarget = {
      [methodName]: jest.fn().mockResolvedValue(undefined),
    };
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => resendTarget,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
    });

    expect(resendTarget[methodName]).toHaveBeenCalledWith('first');
    expect(queue.list()).toEqual([]);
  });
});
