import {
  CONSOLE_NEVER_QUEUED_WRITE_METHODS,
  CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
  CONSOLE_RATE_LIMIT_WRITE_METHODS,
} from './consoleRateLimitWriteMethods';
import {
  resendQueuedRateLimitWrites,
  wrapWithRateLimitWriteQueue,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { runWithOwnerSeen } from './consoleRateLimitWriteRouting';

const inMemoryQueue = (): RateLimitWriteQueue => {
  const items: RateLimitQueuedWrite[] = [];
  return {
    append: (item) => items.push(item),
    list: () => [...items],
    update: () => undefined,
    remove: () => undefined,
    deadLetter: () => undefined,
  };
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
      Object.assign({ commentIds: ['comment-1', 'comment-2'] }),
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
    const target = {
      [methodName]: jest.fn().mockRejectedValue(error),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: CONSOLE_RATE_LIMIT_WRITE_METHODS,
      tokenKey: 'https://github.com/acme/portal/issues/1',
      queue,
      now: () => new Date('2026-10-25T00:00:00.000Z'),
      log: () => undefined,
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
      now: () => new Date('2026-10-25T01:00:00.000Z'),
      log: () => undefined,
    });
    expect(resendTarget[methodName]).toHaveBeenCalledWith('first');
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

      const result: unknown = await wrapped[methodName](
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
