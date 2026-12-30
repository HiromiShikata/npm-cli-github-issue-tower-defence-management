import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, type MockProxy } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { IssueComment } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  createRateLimitRequestDeferrer,
  resendQueuedRateLimitWrites,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
  wrapWithRateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import * as projectConfig from '../cli/projectConfig';
import {
  createLiveIssueReplayGuard,
  SkippedWriteNotice,
} from './consoleRateLimitWriteRouting';
import {
  handleCreateIssue,
  handleCreateWorkflowIssue,
  handleDeleteAllComments,
  handleIssueCommentBodyUpdate,
  handleIssueBodyUpdate,
  handleIssueRename,
  handleReview,
  handleProjectMaxPreparingUpdate,
  handleStoryColor,
  handleStoryRename,
  createConsoleRequestReplayTarget,
  type ConsoleOperationContext,
} from './consoleOperationApi';
import {
  recordProjectSettingsReadCount,
  setProjectSettingsReadCountFilePath,
} from './consoleReadApi';

const issueUrl = 'https://github.com/acme/portal/issues/1';
const projectUrl = 'https://github.com/orgs/acme/projects/1';

const issue: Issue = {
  ...mock<Issue>(),
  url: issueUrl,
  org: 'acme',
  repo: 'portal',
  number: 1,
  title: 'Issue title',
  body: 'Issue body',
  itemId: 'PVTI_item',
  labels: [],
  status: 'Todo',
  isPr: false,
};

const project: Project = {
  ...mock<Project>(),
  id: 'PVT_project',
  url: projectUrl,
  status: {
    ...mock<Project['status']>(),
    statuses: [
      { id: 'todo', name: 'Todo', color: 'GRAY', description: '' },
      {
        id: 'awaiting-workspace',
        name: 'Awaiting Workspace',
        color: 'BLUE',
        description: '',
      },
    ],
  },
};

const queueFor = (items: RateLimitQueuedWrite[]): RateLimitWriteQueue => ({
  append: (item) => items.push(item),
  list: () => items,
  update: (item) => {
    const index = items.findIndex((current) => current.id === item.id);
    if (index >= 0) items[index] = item;
  },
  remove: (id) => {
    const index = items.findIndex((current) => current.id === id);
    if (index >= 0) items.splice(index, 1);
  },
  deadLetter: (id) => {
    const index = items.findIndex((current) => current.id === id);
    if (index >= 0) items.splice(index, 1);
  },
});

const contextFor = (
  repository: IssueRepository,
  overrides: Partial<ConsoleOperationContext> = {},
): ConsoleOperationContext => ({
  resolveIssueRepository: () => repository,
  resolveProject: async () => ({ pjcode: 'acme', project }),
  isPjcodeConfigured: () => true,
  isRepositoryConfigured: () => true,
  consoleDataOutputDir: null,
  issueAttachmentRepository: null,
  resolveProjectRepository: null,
  invalidateProject: null,
  updateProjectCacheEntry: null,
  patchItemIntoQueuedTab: null,
  resolveWorkflowProjectBinding: null,
  workflowRepositoryNameWithOwner: null,
  ...overrides,
});

const rateLimitError = () =>
  new GitHubRateLimitError(
    'GitHub API rate limit exceeded',
    '2026-12-20T01:00:00.000Z',
  );

const comment = (id: number): IssueComment => ({
  id,
  author: 'owner',
  body: 'comment body',
  createdAt: new Date('2026-12-20T00:00:00.000Z'),
});

const replayTargetFor = (
  repository: IssueRepository,
): Record<string, (...args: unknown[]) => Promise<unknown>> => ({
  updateIssueCommentBody: async (...args) => {
    const [commentValue, body] = args;
    if (
      typeof body !== 'string' ||
      typeof commentValue !== 'object' ||
      commentValue === null ||
      !('org' in commentValue) ||
      !('repo' in commentValue) ||
      !('commentId' in commentValue) ||
      typeof commentValue.org !== 'string' ||
      typeof commentValue.repo !== 'string' ||
      typeof commentValue.commentId !== 'number'
    ) {
      throw new Error('invalid queued comment edit');
    }
    await repository.updateIssueCommentBody(
      {
        org: commentValue.org,
        repo: commentValue.repo,
        commentId: commentValue.commentId,
      },
      body,
    );
  },
  deleteAllCommentsByUrl: async (...args) => {
    const [url, commentIds] = args;
    if (typeof url !== 'string') throw new Error('invalid queued comment URL');
    if (
      commentIds !== undefined &&
      (!Array.isArray(commentIds) ||
        !commentIds.every(
          (id) => typeof id === 'number' || typeof id === 'string',
        ))
    ) {
      throw new Error('invalid queued comment IDs');
    }
    if (commentIds === undefined) {
      await repository.deleteAllCommentsByUrl(url);
    } else {
      await repository.deleteAllCommentsByUrl(url, commentIds);
    }
  },
});

const rejectQueuedWrite = (
  repository: MockProxy<IssueRepository>,
  methodName: 'updateIssueCommentBody' | 'deleteAllCommentsByUrl',
): void => {
  if (methodName === 'updateIssueCommentBody') {
    repository.updateIssueCommentBody.mockRejectedValue(rateLimitError());
    return;
  }
  repository.deleteAllCommentsByUrl.mockRejectedValue(rateLimitError());
};

const prUrl = 'https://github.com/acme/portal/pull/1';

const reviewBody = (overrides: Record<string, unknown> = {}) => ({
  pjcode: 'acme',
  action: 'approve_and_merge',
  prUrl,
  issueUrl,
  projectItemId: 'PVTI_item',
  expectedStatusName: 'Todo',
  headSha: 'head-1',
  actionId: 'action-review',
  ...overrides,
});

const arrangeSuccessfulReviewReplay = (
  repository: MockProxy<IssueRepository>,
  overrides: {
    issue?: Partial<Issue>;
    detail?: Record<string, unknown>;
    status?: Record<string, unknown>;
  } = {},
) => {
  repository.getProjectItemById.mockResolvedValue({
    itemId: 'PVTI_item',
    projectId: project.id,
    url: prUrl,
    isPr: true,
  });
  repository.getOpenPullRequest.mockResolvedValue({
    url: prUrl,
    branchName: 'feature',
    createdAt: new Date(),
    isDraft: false,
    isConflicted: false,
    mergeable: 'MERGEABLE',
    isPassedAllCiJob: true,
    isCiStateSuccess: true,
    isResolvedAllReviewComments: true,
    isBranchOutOfDate: false,
    missingRequiredCheckNames: [],
    reviewDecision: null,
    ciStatusAvailability: 'AVAILABLE',
    ...overrides.status,
  });
  repository.getPullRequestDetail.mockResolvedValue({
    title: 'PR',
    state: 'OPEN',
    merged: false,
    isDraft: false,
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    headRefName: 'feature',
    baseRefName: 'main',
    headSha: 'head-1',
    author: 'contributor',
    files: [],
    ...overrides.detail,
  });
  repository.getAuthenticatedUserLogin.mockResolvedValue('owner');
  repository.getIssueByUrl.mockResolvedValue({
    ...issue,
    ...overrides.issue,
  });
  repository.approvePullRequest.mockResolvedValue(undefined);
  repository.mergePullRequest.mockResolvedValue(undefined);
};

describe('console writes with a rate-limited pre-read', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    {
      name: 'title',
      method: 'updateIssueTitle',
      field: 'title',
      run: (repository: IssueRepository) =>
        handleIssueRename(contextFor(repository), {
          issueUrl,
          newTitle: 'New title',
        }),
      write: (repository: MockProxy<IssueRepository>) => {
        repository.updateIssueTitle.mockRejectedValue(rateLimitError());
      },
    },
    {
      name: 'body',
      method: 'updateIssueBody',
      field: 'body',
      run: (repository: IssueRepository) =>
        handleIssueBodyUpdate(contextFor(repository), {
          issueUrl,
          body: 'New body',
        }),
      write: (repository: MockProxy<IssueRepository>) => {
        repository.updateIssueBody.mockRejectedValue(rateLimitError());
      },
    },
  ])(
    'queues an unseen $name write with a null owner-seen value',
    async ({ method, field, run, write }) => {
      const repository = mock<IssueRepository>();
      repository.getIssueByUrlForWritePreRead.mockRejectedValue(
        rateLimitError(),
      );
      repository.getIssueByUrl.mockRejectedValue(rateLimitError());
      write(repository);
      const items: RateLimitQueuedWrite[] = [];
      const queuedRepository = wrapWithRateLimitWriteQueue({
        target: repository,
        methodNames: [method],
        tokenKey: issueUrl,
        queue: queueFor(items),
        now: () => new Date('2026-12-20T00:00:00.000Z'),
        log: () => undefined,
      });

      await expect(run(queuedRepository)).resolves.toMatchObject({
        statusCode: 200,
        body: { ok: true, queued: true },
      });
      expect(items).toHaveLength(1);
      expect(items[0]?.ownerSeen).toEqual({ [field]: null });
    },
  );

  it.each([
    {
      name: 'title',
      method: 'updateIssueTitle',
      field: 'title',
      value: 'New title',
    },
    {
      name: 'body',
      method: 'updateIssueBody',
      field: 'body',
      value: 'New body',
    },
  ])(
    'replays an unseen $name write when the issue was not updated after enqueue',
    async ({ method, field, value }) => {
      const replayMethod = jest.fn().mockResolvedValue(undefined);
      const items: RateLimitQueuedWrite[] = [
        {
          id: `unseen-${field}`,
          method,
          tokenKey: issueUrl,
          args: [issue, value],
          enqueuedAt: '2026-12-20T00:00:00.000Z',
          rateLimitResetAt: '2026-12-20T01:00:00.000Z',
          resendAttempts: 0,
          ownerSeen: { [field]: null },
        },
      ];
      const liveIssue =
        field === 'title'
          ? { title: null, issueUpdatedAt: '2026-12-20T00:00:00.000Z' }
          : { body: null, issueUpdatedAt: '2026-12-20T00:00:00.000Z' };
      const replay = {
        queue: queueFor(items),
        resolveTarget: () => ({ [method]: replayMethod }),
        shouldSend: createLiveIssueReplayGuard({
          readLiveIssue: async () => liveIssue,
          log: () => undefined,
        }),
        now: () => new Date('2026-12-20T01:00:00.000Z'),
        log: () => undefined,
      };

      await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
        expect.objectContaining({ sent: 1 }),
      );
      expect(replayMethod).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      name: 'title',
      method: 'updateIssueTitle',
      field: 'title',
      value: 'New title',
    },
    {
      name: 'body',
      method: 'updateIssueBody',
      field: 'body',
      value: 'New body',
    },
  ])(
    'records a skipped unseen $name write when the issue was updated later',
    async ({ method, field, value }) => {
      const replayMethod = jest.fn().mockResolvedValue(undefined);
      const postSkippedWriteRecord = jest.fn().mockResolvedValue(undefined);
      const items: RateLimitQueuedWrite[] = [
        {
          id: `changed-unseen-${field}`,
          method,
          tokenKey: issueUrl,
          args: [issue, value],
          enqueuedAt: '2026-12-20T00:00:00.000Z',
          rateLimitResetAt: '2026-12-20T01:00:00.000Z',
          resendAttempts: 0,
          ownerSeen: { [field]: null },
        },
      ];
      const liveIssue =
        field === 'title'
          ? { title: null, issueUpdatedAt: '2026-12-20T00:00:01.000Z' }
          : { body: null, issueUpdatedAt: '2026-12-20T00:00:01.000Z' };
      const replay = {
        queue: queueFor(items),
        resolveTarget: () => ({ [method]: replayMethod }),
        shouldSend: createLiveIssueReplayGuard({
          readLiveIssue: async () => liveIssue,
          log: () => undefined,
        }),
        postSkippedWriteRecord,
        now: () => new Date('2026-12-20T01:00:00.000Z'),
        log: () => undefined,
      };

      await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
        expect.objectContaining({ sent: 0 }),
      );
      expect(replayMethod).not.toHaveBeenCalled();
      expect(postSkippedWriteRecord).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      name: 'issue comment body update',
      methodName: 'updateIssueCommentBody' satisfies
        'updateIssueCommentBody' | 'deleteAllCommentsByUrl',
      run: (repository: IssueRepository) =>
        handleIssueCommentBodyUpdate(contextFor(repository), {
          issueUrl,
          commentId: 7,
          body: 'new comment body',
        }),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getIssueByUrl.mockResolvedValue(issue);
        repository.getIssueOrPullRequestComments.mockRejectedValue(
          rateLimitError(),
        );
      },
    },
    {
      name: 'delete all comments',
      methodName: 'deleteAllCommentsByUrl' satisfies
        'updateIssueCommentBody' | 'deleteAllCommentsByUrl',
      run: (repository: IssueRepository) =>
        handleDeleteAllComments(contextFor(repository), { issueUrl }),
      arrange: (repository: MockProxy<IssueRepository>) => {
        repository.getIssueOrPullRequestComments.mockRejectedValue(
          rateLimitError(),
        );
      },
    },
  ])(
    'saves the $name write when its pre-read and write are rate limited',
    async ({ methodName, run, arrange }) => {
      const repository = mock<IssueRepository>();
      arrange(repository);
      if (
        methodName !== 'updateIssueCommentBody' &&
        methodName !== 'deleteAllCommentsByUrl'
      ) {
        throw new Error(`unsupported rate-limited write: ${methodName}`);
      }
      rejectQueuedWrite(repository, methodName);
      const items: RateLimitQueuedWrite[] = [];
      const queuedRepository = wrapWithRateLimitWriteQueue({
        target: repository,
        methodNames: [methodName],
        tokenKey: issueUrl,
        queue: queueFor(items),
        now: () => new Date('2026-12-20T00:00:00.000Z'),
        log: () => undefined,
      });

      const response = await run(queuedRepository);

      expect(response).toMatchObject({
        statusCode: 200,
        body: { ok: true, queued: true },
      });
      expect(items).toHaveLength(1);
      expect(items[0]?.method).toBe(methodName);
    },
  );

  it('uses the count displayed by the UI when the settings pre-read is rate limited', async () => {
    const settingsReadCountPath = join(
      mkdtempSync(join(tmpdir(), 'tdpm-settings-read-count-')),
      'counts.json',
    );
    setProjectSettingsReadCountFilePath(settingsReadCountPath);
    recordProjectSettingsReadCount(projectUrl, 7);
    setProjectSettingsReadCountFilePath(settingsReadCountPath);
    const updateMaxPreparingIssuesCount = jest
      .fn()
      .mockRejectedValue(rateLimitError());
    const items: RateLimitQueuedWrite[] = [];
    const settingsRepository = wrapWithRateLimitWriteQueue({
      target: { updateMaxPreparingIssuesCount },
      methodNames: ['updateMaxPreparingIssuesCount'],
      tokenKey: projectUrl,
      queue: queueFor(items),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });
    jest
      .spyOn(projectConfig, 'fetchProjectReadme')
      .mockRejectedValue(rateLimitError());

    const response = await handleProjectMaxPreparingUpdate(
      contextFor(mock<IssueRepository>(), {
        resolveProjectSettingsRepository: () => settingsRepository,
      }),
      () => 'token',
      {
        pjcode: 'acme',
        maximumPreparingIssuesCount: 9,
      },
    );

    expect(response).toMatchObject({
      statusCode: 200,
      body: { ok: true, queued: true },
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.ownerSeen).toEqual({ maxPreparingIssuesCount: 7 });

    const replayTarget = { updateMaxPreparingIssuesCount: jest.fn() };
    const replay = {
      queue: queueFor(items),
      resolveTarget: () => replayTarget,
      shouldSend: createLiveIssueReplayGuard({
        readLiveIssue: async () => ({ maxPreparingIssuesCount: 7 }),
        log: () => undefined,
      }),
      now: () => new Date('2026-12-20T01:00:00.000Z'),
      log: () => undefined,
    };

    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 1 }),
    );
    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 0 }),
    );
    expect(replayTarget.updateMaxPreparingIssuesCount).toHaveBeenCalledTimes(1);
    setProjectSettingsReadCountFilePath(null);
    rmSync(settingsReadCountPath, { recursive: true, force: true });
  });

  it('keeps the ordinary issue comment body update path non-queued', async () => {
    const repository = mock<IssueRepository>();
    repository.getIssueByUrl.mockResolvedValue(issue);
    repository.getIssueOrPullRequestComments.mockResolvedValue([comment(7)]);
    repository.updateIssueCommentBody.mockResolvedValue(undefined);

    const response = await handleIssueCommentBodyUpdate(
      contextFor(repository),
      {
        issueUrl,
        commentId: 7,
        body: 'new comment body',
      },
    );

    expect(response).toEqual({ statusCode: 200, body: { ok: true } });
    expect(repository.updateIssueCommentBody).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: 'unchanged', liveCount: 7, sent: 1 },
    { name: 'changed', liveCount: 8, sent: 0 },
  ])(
    'uses the UI seen settings count when the README read is rate limited and the live count is $name',
    async ({ liveCount, sent }) => {
      setProjectSettingsReadCountFilePath(null);
      const updateMaxPreparingIssuesCount = jest
        .fn()
        .mockRejectedValue(rateLimitError());
      const items: RateLimitQueuedWrite[] = [];
      const settingsRepository = wrapWithRateLimitWriteQueue({
        target: { updateMaxPreparingIssuesCount },
        methodNames: ['updateMaxPreparingIssuesCount'],
        tokenKey: projectUrl,
        queue: queueFor(items),
        now: () => new Date('2026-12-20T00:00:00.000Z'),
        log: () => undefined,
      });
      jest
        .spyOn(projectConfig, 'fetchProjectReadme')
        .mockRejectedValue(rateLimitError());

      const response = await handleProjectMaxPreparingUpdate(
        contextFor(mock<IssueRepository>(), {
          resolveProjectSettingsRepository: () => settingsRepository,
        }),
        () => 'token',
        {
          pjcode: 'acme',
          maximumPreparingIssuesCount: 9,
          seenMaximumPreparingIssuesCount: 7,
        },
      );

      expect(response).toMatchObject({
        statusCode: 200,
        body: { ok: true, queued: true },
      });
      expect(items[0]?.ownerSeen).toEqual({ maxPreparingIssuesCount: 7 });

      const replayTarget = { updateMaxPreparingIssuesCount: jest.fn() };
      const postSkippedWriteRecord = jest.fn().mockResolvedValue(undefined);
      const replay = {
        queue: queueFor(items),
        resolveTarget: () => replayTarget,
        shouldSend: createLiveIssueReplayGuard({
          readLiveIssue: async () => ({ maxPreparingIssuesCount: liveCount }),
          log: () => undefined,
        }),
        postSkippedWriteRecord,
        now: () => new Date('2026-12-20T01:00:00.000Z'),
        log: () => undefined,
      };

      await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
        expect.objectContaining({ sent }),
      );
      expect(replayTarget.updateMaxPreparingIssuesCount).toHaveBeenCalledTimes(
        sent,
      );
      if (sent === 0) {
        expect(postSkippedWriteRecord).toHaveBeenCalledTimes(1);
      }
      setProjectSettingsReadCountFilePath(null);
    },
  );

  it('keeps the ordinary delete all comments path non-queued', async () => {
    const repository = mock<IssueRepository>();
    repository.getIssueOrPullRequestComments.mockResolvedValue([comment(7)]);
    repository.deleteAllCommentsByUrl.mockResolvedValue(undefined);

    const response = await handleDeleteAllComments(contextFor(repository), {
      issueUrl,
    });

    expect(response).toEqual({ statusCode: 200, body: { ok: true } });
    expect(repository.deleteAllCommentsByUrl).toHaveBeenCalledWith(issueUrl);
  });

  it('defers a rate-limited review pre-read without calling a write', async () => {
    const repository = mock<IssueRepository>();
    arrangeSuccessfulReviewReplay(repository);
    repository.getPullRequestDetail.mockRejectedValue(rateLimitError());
    const deferred = jest.fn();
    const response = await handleReview(
      contextFor(repository, { deferRateLimitedRequest: deferred }),
      reviewBody(),
    );

    expect(response).toEqual({
      statusCode: 200,
      body: { ok: true, queued: true },
    });
    expect(deferred).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'review', body: reviewBody() }),
    );
    expect(repository.approvePullRequest).not.toHaveBeenCalled();
  });

  it('does not defer when a review write already ran and a later read is rate limited', async () => {
    const repository = mock<IssueRepository>();
    arrangeSuccessfulReviewReplay(repository);
    repository.getIssueByUrl
      .mockResolvedValueOnce(issue)
      .mockRejectedValue(rateLimitError());
    const deferred = jest.fn();

    const response = await handleReview(
      contextFor(repository, { deferRateLimitedRequest: deferred }),
      reviewBody({ actionId: 'action-review-after-write' }),
    );

    expect(response).toMatchObject({
      statusCode: 500,
      body: { ok: false, merged: true },
    });
    expect(deferred).not.toHaveBeenCalled();
    expect(repository.mergePullRequest).toHaveBeenCalledTimes(1);
  });

  it('defers a rate-limited create pre-read while preserving actionId', async () => {
    const repository = mock<IssueRepository>();
    repository.getAuthenticatedUserLogin.mockRejectedValue(rateLimitError());
    const deferred = jest.fn();
    const body = {
      actionId: 'action-2',
      pjcode: 'acme',
      nameWithOwner: 'acme/portal',
      title: 'Queued issue',
      body: 'Issue body',
      storyName: '',
    };

    const response = await handleCreateIssue(
      contextFor(repository, { deferRateLimitedRequest: deferred }),
      body,
    );

    expect(response.body).toMatchObject({
      ok: false,
      rateLimitResetAt: '2026-12-20T01:00:00.000Z',
    });
    expect(deferred).toHaveBeenCalledWith({
      operation: 'create_issue',
      body,
      rateLimitResetAt: '2026-12-20T01:00:00.000Z',
    });
    expect(repository.createNewIssue).not.toHaveBeenCalled();
  });

  it('does not defer a non-rate-limit review pre-read', async () => {
    const repository = mock<IssueRepository>();
    arrangeSuccessfulReviewReplay(repository);
    repository.getPullRequestDetail.mockRejectedValue(
      Object.assign(new Error('not found'), { status: 404 }),
    );
    const deferred = jest.fn();

    await expect(
      handleReview(
        contextFor(repository, { deferRateLimitedRequest: deferred }),
        reviewBody(),
      ),
    ).resolves.toMatchObject({
      statusCode: 500,
      body: { ok: false, error: 'not found' },
    });
    expect(deferred).not.toHaveBeenCalled();
    expect(repository.approvePullRequest).not.toHaveBeenCalled();
  });

  it('does not defer a non-rate-limit create pre-read', async () => {
    const repository = mock<IssueRepository>();
    repository.getAuthenticatedUserLogin.mockRejectedValue(
      Object.assign(new Error('not found'), { status: 404 }),
    );
    const deferred = jest.fn();
    const body = {
      actionId: 'action-404',
      pjcode: 'acme',
      nameWithOwner: 'acme/portal',
      title: 'Queued issue',
      body: 'Issue body',
      storyName: '',
    };

    await expect(
      handleCreateIssue(
        contextFor(repository, { deferRateLimitedRequest: deferred }),
        body,
      ),
    ).resolves.toMatchObject({
      statusCode: 500,
      body: { ok: false, error: 'not found' },
    });
    expect(deferred).not.toHaveBeenCalled();
    expect(repository.createNewIssue).not.toHaveBeenCalled();
  });

  it('propagates a rate limit from delete-all after a successful list read', async () => {
    const repository = mock<IssueRepository>();
    repository.getIssueOrPullRequestComments.mockResolvedValue([comment(7)]);
    repository.deleteAllCommentsByUrl.mockRejectedValue(rateLimitError());

    await expect(
      handleDeleteAllComments(contextFor(repository), { issueUrl }),
    ).rejects.toEqual(expect.any(GitHubRateLimitError));
    expect(repository.deleteAllCommentsByUrl).toHaveBeenCalledTimes(1);
    expect(repository.deleteAllCommentsByUrl).toHaveBeenCalledWith(issueUrl);
  });

  it('appends a console request queue entry and removes a replaced entry', () => {
    const items: RateLimitQueuedWrite[] = [];
    const queue = queueFor(items);
    const defer = createRateLimitRequestDeferrer({
      queue,
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });

    defer({
      operation: 'create_issue',
      body: { actionId: 'action-3', title: 'Queued issue' },
      rateLimitResetAt: '2026-12-20T01:00:00.000Z',
      replacesQueueEntryId: 'old-entry',
    });

    expect(items).toEqual([
      expect.objectContaining({
        method: 'replayConsoleRequest',
        args: ['create_issue', { actionId: 'action-3', title: 'Queued issue' }],
        tokenKey: 'console-request',
        enqueuedAt: '2026-12-20T00:00:00.000Z',
        rateLimitResetAt: '2026-12-20T01:00:00.000Z',
      }),
    ]);
  });

  it('replays a console request exactly once', async () => {
    const items: RateLimitQueuedWrite[] = [
      {
        id: 'console-1',
        method: 'replayConsoleRequest',
        args: ['create_issue', { actionId: 'action-4' }],
        tokenKey: 'console-request',
        enqueuedAt: '2026-12-20T00:00:00.000Z',
        rateLimitResetAt: '2026-12-20T01:00:00.000Z',
        resendAttempts: 0,
      },
    ];
    const replayConsoleRequest = jest.fn().mockResolvedValue(undefined);
    const replay = {
      queue: queueFor(items),
      resolveTarget: () => ({ replayConsoleRequest }),
      now: () => new Date('2026-12-20T01:00:00.000Z'),
      log: () => undefined,
    };

    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 1 }),
    );
    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 0 }),
    );
    expect(replayConsoleRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'status differs',
      overrides: { issue: { status: 'Done' } },
    },
    {
      name: 'head SHA differs',
      overrides: { detail: { headSha: 'head-2' } },
    },
    {
      name: 'CI is failing',
      overrides: { status: { isPassedAllCiJob: false } },
    },
    {
      name: 'pull request is conflicted',
      overrides: { status: { isConflicted: true } },
    },
  ])(
    'records a changed target when $name and never sends the operation',
    async ({ overrides }) => {
      const repository = mock<IssueRepository>();
      arrangeSuccessfulReviewReplay(repository, overrides);
      const target = createConsoleRequestReplayTarget(contextFor(repository));

      try {
        await target.replayConsoleRequest(
          'review',
          reviewBody({ actionAt: '2026-12-20T00:00:00.000Z' }),
        );
        fail('expected a skipped write notice');
      } catch (error: unknown) {
        if (!(error instanceof SkippedWriteNotice)) throw error;
        expect(error.record.issueUrl).toBe(prUrl);
        expect(error.record.text).toContain('approve_and_merge');
      }
      expect(repository.approvePullRequest).not.toHaveBeenCalled();
      expect(repository.mergePullRequest).not.toHaveBeenCalled();
    },
  );

  it('does not queue a non-rate-limit error', async () => {
    const items: RateLimitQueuedWrite[] = [];
    const repository = {
      updateIssueTitle: jest
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('forbidden'), { status: 403 }),
        ),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target: repository,
      methodNames: ['updateIssueTitle'],
      tokenKey: issueUrl,
      queue: queueFor(items),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });

    await expect(wrapped.updateIssueTitle(issue, 'New title')).rejects.toThrow(
      'forbidden',
    );
    expect(items).toEqual([]);
  });

  it('queues workflow issue creation through the repository write wrapper', async () => {
    const items: RateLimitQueuedWrite[] = [];
    const repository = mock<IssueRepository>();
    repository.createNewIssue.mockRejectedValue(rateLimitError());
    const queuedRepository = wrapWithRateLimitWriteQueue({
      target: repository,
      methodNames: ['createNewIssue'],
      tokenKey: 'https://github.com/acme/portal',
      queue: queueFor(items),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });

    const response = await handleCreateWorkflowIssue(
      queuedRepository,
      { nameWithOwner: 'acme/portal', title: 'Workflow issue' },
      () => true,
    );

    expect(response.body).toMatchObject({ ok: true, queued: true });
    expect(items[0]?.method).toBe('createNewIssue');
  });

  it('queues a story list write when project refresh is rate limited', async () => {
    const items: RateLimitQueuedWrite[] = [];
    const projectWithStory: Project & { story: NonNullable<Project['story']> } =
      {
        ...project,
        story: {
          name: 'Story',
          fieldId: 'story-field',
          databaseId: 1,
          stories: [
            { id: 'todo', name: 'Todo', color: 'GRAY', description: '' },
          ],
          workflowManagementStory: { id: 'todo', name: 'Todo' },
        },
      };
    const projectRepository = {
      getProject: jest.fn().mockRejectedValue(rateLimitError()),
      updateStoryList: jest.fn().mockRejectedValue(rateLimitError()),
    };
    const queuedProjectRepository = wrapWithRateLimitWriteQueue({
      target: projectRepository,
      methodNames: ['updateStoryList'],
      tokenKey: projectUrl,
      queue: queueFor(items),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });
    const response = await handleStoryRename(
      contextFor(mock<IssueRepository>(), {
        resolveProject: async () => ({
          pjcode: 'acme',
          project: projectWithStory,
        }),
        resolveProjectRepository: () => queuedProjectRepository,
      }),
      {
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        storyOptionId: 'todo',
        newName: 'Renamed',
      },
    );

    expect(response.statusCode).toBe(200);
    expect(items).toHaveLength(1);
    expect(items[0]?.method).toBe('updateStoryList');
  });

  it('queues a story color write when project refresh is rate limited', async () => {
    const items: RateLimitQueuedWrite[] = [];
    const projectWithStory: Project & {
      story: NonNullable<Project['story']>;
    } = {
      ...project,
      story: {
        name: 'Story',
        fieldId: 'story-field',
        databaseId: 1,
        stories: [{ id: 'todo', name: 'Todo', color: 'GRAY', description: '' }],
        workflowManagementStory: { id: 'todo', name: 'Todo' },
      },
    };
    const projectRepository = {
      getProject: jest.fn().mockRejectedValue(rateLimitError()),
      updateStoryList: jest.fn(),
    };
    const issueRepository = mock<IssueRepository>();
    issueRepository.updateStoryOptionColor.mockRejectedValue(rateLimitError());
    const queuedIssueRepository = wrapWithRateLimitWriteQueue({
      target: issueRepository,
      methodNames: ['updateStoryOptionColor'],
      tokenKey: projectUrl,
      queue: queueFor(items),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });

    const response = await handleStoryColor(
      contextFor(mock<IssueRepository>(), {
        resolveProject: async () => ({
          pjcode: 'acme',
          project: projectWithStory,
        }),
        resolveProjectRepository: () => projectRepository,
        resolveIssueRepository: () => queuedIssueRepository,
      }),
      {
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        storyOptionId: 'todo',
        newColor: 'BLUE',
      },
    );

    expect(response.statusCode).toBe(200);
    expect(items).toHaveLength(1);
    expect(items[0]?.method).toBe('updateStoryOptionColor');
  });

  it('replays a comment edit when comments have not changed since enqueue', async () => {
    const items: RateLimitQueuedWrite[] = [];
    const repository = mock<IssueRepository>();
    repository.getIssueByUrl.mockResolvedValue(issue);
    repository.getIssueOrPullRequestComments.mockRejectedValue(
      rateLimitError(),
    );
    repository.updateIssueCommentBody.mockRejectedValue(rateLimitError());
    const queuedRepository = wrapWithRateLimitWriteQueue({
      target: repository,
      methodNames: ['updateIssueCommentBody'],
      tokenKey: issueUrl,
      queue: queueFor(items),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });

    await handleIssueCommentBodyUpdate(contextFor(queuedRepository), {
      issueUrl,
      commentId: 7,
      body: 'new comment body',
    });
    repository.updateIssueCommentBody.mockResolvedValue(undefined);
    const replay = {
      queue: queueFor(items),
      resolveTarget: () => replayTargetFor(repository),
      shouldSend: createLiveIssueReplayGuard({
        readLiveIssue: async () => ({
          commentsChangedAt: '2026-12-20T00:00:00.000Z',
        }),
        log: () => undefined,
      }),
      now: () => new Date('2026-12-20T01:00:00.000Z'),
      log: () => undefined,
    };

    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 1 }),
    );
    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 0 }),
    );
    expect(repository.updateIssueCommentBody).toHaveBeenCalledTimes(2);
  });

  it('records a changed comment edit without sending it', async () => {
    const items: RateLimitQueuedWrite[] = [];
    const repository = mock<IssueRepository>();
    repository.getIssueByUrl.mockResolvedValue(issue);
    repository.getIssueOrPullRequestComments.mockRejectedValue(
      rateLimitError(),
    );
    repository.updateIssueCommentBody.mockRejectedValue(rateLimitError());
    const queuedRepository = wrapWithRateLimitWriteQueue({
      target: repository,
      methodNames: ['updateIssueCommentBody'],
      tokenKey: issueUrl,
      queue: queueFor(items),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });
    await handleIssueCommentBodyUpdate(contextFor(queuedRepository), {
      issueUrl,
      commentId: 7,
      body: 'new comment body',
    });
    const postSkippedWriteRecord = jest.fn().mockResolvedValue(undefined);
    const replay = {
      queue: queueFor(items),
      resolveTarget: () => replayTargetFor(repository),
      shouldSend: createLiveIssueReplayGuard({
        readLiveIssue: async () => ({
          commentsChangedAt: '2026-12-20T00:00:01.000Z',
        }),
        log: () => undefined,
      }),
      postSkippedWriteRecord,
      now: () => new Date('2026-12-20T01:00:00.000Z'),
      log: () => undefined,
    };

    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 0 }),
    );
    expect(repository.updateIssueCommentBody).toHaveBeenCalledTimes(1);
    expect(postSkippedWriteRecord).toHaveBeenCalledWith(
      expect.objectContaining({ issueUrl }),
    );
  });

  it('replays an id-less delete-all when comments have not changed since enqueue', async () => {
    const items: RateLimitQueuedWrite[] = [];
    const repository = mock<IssueRepository>();
    repository.getIssueOrPullRequestComments.mockRejectedValue(
      rateLimitError(),
    );
    repository.deleteAllCommentsByUrl.mockRejectedValue(rateLimitError());
    const queuedRepository = wrapWithRateLimitWriteQueue({
      target: repository,
      methodNames: ['deleteAllCommentsByUrl'],
      tokenKey: issueUrl,
      queue: queueFor(items),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });
    await handleDeleteAllComments(contextFor(queuedRepository), { issueUrl });
    repository.deleteAllCommentsByUrl.mockResolvedValue(undefined);
    const replay = {
      queue: queueFor(items),
      resolveTarget: () => replayTargetFor(repository),
      shouldSend: createLiveIssueReplayGuard({
        readLiveIssue: async () => ({ commentsChangedAt: null }),
        log: () => undefined,
      }),
      now: () => new Date('2026-12-20T01:00:00.000Z'),
      log: () => undefined,
    };
    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 1 }),
    );
    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 0 }),
    );
    expect(repository.deleteAllCommentsByUrl).toHaveBeenCalledTimes(2);
    expect(repository.deleteAllCommentsByUrl).toHaveBeenLastCalledWith(
      issueUrl,
    );
  });

  it('replays an id-based delete-all even when a newer comment exists', async () => {
    const items: RateLimitQueuedWrite[] = [
      {
        id: 'delete-comments-with-ids',
        method: 'deleteAllCommentsByUrl',
        tokenKey: issueUrl,
        args: [issueUrl, [7]],
        enqueuedAt: '2026-12-20T00:00:00.000Z',
        rateLimitResetAt: '2026-12-20T01:00:00.000Z',
        resendAttempts: 0,
        ownerSeen: { commentIds: [7] },
      },
    ];
    const repository = mock<IssueRepository>();
    const replay = {
      queue: queueFor(items),
      resolveTarget: () => replayTargetFor(repository),
      shouldSend: createLiveIssueReplayGuard({
        readLiveIssue: async () => ({
          commentsChangedAt: '2026-12-20T00:00:01.000Z',
        }),
        log: () => undefined,
      }),
      now: () => new Date('2026-12-20T01:00:00.000Z'),
      log: () => undefined,
    };

    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 1 }),
    );
    expect(repository.deleteAllCommentsByUrl).toHaveBeenCalledWith(
      issueUrl,
      [7],
    );
  });

  it('records a changed id-less delete-all without sending it', async () => {
    const items: RateLimitQueuedWrite[] = [];
    const repository = mock<IssueRepository>();
    repository.getIssueOrPullRequestComments.mockRejectedValue(
      rateLimitError(),
    );
    repository.deleteAllCommentsByUrl.mockRejectedValue(rateLimitError());
    const queuedRepository = wrapWithRateLimitWriteQueue({
      target: repository,
      methodNames: ['deleteAllCommentsByUrl'],
      tokenKey: issueUrl,
      queue: queueFor(items),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });
    await handleDeleteAllComments(contextFor(queuedRepository), { issueUrl });
    const postSkippedWriteRecord = jest.fn().mockResolvedValue(undefined);
    const replay = {
      queue: queueFor(items),
      resolveTarget: () => replayTargetFor(repository),
      shouldSend: createLiveIssueReplayGuard({
        readLiveIssue: async () => ({
          commentsChangedAt: '2026-12-20T00:00:01.000Z',
        }),
        log: () => undefined,
      }),
      postSkippedWriteRecord,
      now: () => new Date('2026-12-20T01:00:00.000Z'),
      log: () => undefined,
    };
    await expect(resendQueuedRateLimitWrites(replay)).resolves.toEqual(
      expect.objectContaining({ sent: 0 }),
    );
    expect(repository.deleteAllCommentsByUrl).toHaveBeenCalledTimes(1);
    expect(postSkippedWriteRecord).toHaveBeenCalledWith(
      expect.objectContaining({ issueUrl }),
    );
  });

  it('replays an unchanged approve and merge request exactly once', async () => {
    const repository = mock<IssueRepository>();
    arrangeSuccessfulReviewReplay(repository);
    const target = createConsoleRequestReplayTarget(contextFor(repository));
    const body = reviewBody({
      actionAt: '2026-12-20T00:00:00.000Z',
    });

    await expect(
      target.replayConsoleRequest('review', body),
    ).resolves.toBeUndefined();
    expect(repository.approvePullRequest).toHaveBeenCalledTimes(1);
    expect(repository.mergePullRequest).toHaveBeenCalledTimes(1);
  });

  it('keeps a console replay queued while the rate limit is still exhausted', async () => {
    const repository = mock<IssueRepository>();
    repository.getPullRequestDetail.mockRejectedValue(rateLimitError());
    const target = createConsoleRequestReplayTarget(contextFor(repository));
    await expect(
      target.replayConsoleRequest('review', reviewBody()),
    ).rejects.toEqual(expect.any(GitHubRateLimitError));
  });

  it('queues a rate-limited create write once and replays the whole creation', async () => {
    const items: RateLimitQueuedWrite[] = [];
    const repository = mock<IssueRepository>();
    repository.getAuthenticatedUserLogin.mockResolvedValue('owner');
    repository.listIssuesCreatedSince.mockResolvedValue([]);
    repository.createNewIssue.mockRejectedValue(rateLimitError());
    const queuedRepository = wrapWithRateLimitWriteQueue({
      target: repository,
      methodNames: ['createNewIssue'],
      tokenKey: 'https://github.com/acme/portal',
      queue: queueFor(items),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });
    const body = {
      actionId: 'action-create',
      pjcode: 'acme',
      nameWithOwner: 'acme/portal',
      title: 'Queued issue',
      body: 'Issue body',
      storyName: '',
    };
    const deferred = jest.fn();
    const response = await handleCreateIssue(
      contextFor(queuedRepository, {
        deferRateLimitedRequest: deferred,
      }),
      body,
    );
    expect(response.body).toMatchObject({ ok: false });
    expect(items).toHaveLength(1);
    expect(items[0]?.method).toBe('replayConsoleRequest');
    const replayRepository = mock<IssueRepository>();
    replayRepository.getAuthenticatedUserLogin.mockResolvedValue('owner');
    replayRepository.listIssuesCreatedSince.mockResolvedValue([]);
    replayRepository.createNewIssue.mockResolvedValue(42);
    replayRepository.addIssueToProject.mockResolvedValue('PVTI_created');
    const replayTarget = createConsoleRequestReplayTarget(
      contextFor(replayRepository),
    );
    await expect(
      replayTarget.replayConsoleRequest('create_issue', body),
    ).resolves.toBeUndefined();
    expect(replayRepository.createNewIssue).toHaveBeenCalledTimes(1);
    expect(replayRepository.addIssueToProject).toHaveBeenCalledTimes(1);
  });
});
