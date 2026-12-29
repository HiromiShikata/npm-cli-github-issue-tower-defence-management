import { mkdtempSync, promises as fs, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, type MockProxy } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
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
  createConsoleRequestReplayTarget,
  createLiveIssueReplayGuard,
  SkippedWriteNotice,
} from './consoleRateLimitWriteRouting';
import {
  handleCreateIssue,
  handleCreateWorkflowIssue,
  handleDeleteAllComments,
  handleIssueCommentBodyUpdate,
  handleReview,
  handleProjectMaxPreparingUpdate,
  handleStoryColor,
  handleStoryRename,
  type ConsoleOperationContext,
} from './consoleOperationApi';
import { setProjectSettingsReadCountFilePath } from './consoleReadApi';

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
    statuses: [{ id: 'todo', name: 'Todo', color: 'GRAY', description: '' }],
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

describe('console writes with a rate-limited pre-read', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    {
      name: 'issue comment body update',
      methodName: 'updateIssueCommentBody' as const,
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
      methodName: 'deleteAllCommentsByUrl' as const,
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
      repository[methodName].mockRejectedValue(rateLimitError());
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
    await fs.writeFile(settingsReadCountPath, JSON.stringify({ acme: 7 }));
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
    repository.getIssueOrPullRequestComments.mockResolvedValue([
      { id: 7, body: 'old comment body' },
    ] as never);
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

  it('keeps the ordinary delete all comments path non-queued', async () => {
    const repository = mock<IssueRepository>();
    repository.getIssueOrPullRequestComments.mockResolvedValue([
      { id: 7, body: 'comment body' },
    ] as never);
    repository.deleteAllCommentsByUrl.mockResolvedValue(undefined);

    const response = await handleDeleteAllComments(contextFor(repository), {
      issueUrl,
    });

    expect(response).toEqual({ statusCode: 200, body: { ok: true } });
    expect(repository.deleteAllCommentsByUrl).toHaveBeenCalledWith(issueUrl);
  });

  it('defers a rate-limited review pre-read without calling a write', async () => {
    const repository = mock<IssueRepository>();
    repository.getPullRequestDetail.mockRejectedValue(rateLimitError());
    const deferred = jest.fn();
    const response = await handleReview(
      contextFor(repository, { deferRateLimitedRequest: deferred }),
      {
        action: 'approve_and_merge',
        prUrl: 'https://github.com/acme/portal/pull/1',
        projectItemId: 'PVTI_item',
        headSha: 'head-1',
        actionId: 'action-1',
      },
    );

    expect(response).toEqual({
      statusCode: 200,
      body: { ok: true, queued: true },
    });
    expect(deferred).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'review' }),
    );
    expect(repository.approvePullRequest).not.toHaveBeenCalled();
  });

  it('defers a rate-limited create pre-read while preserving actionId', async () => {
    const repository = mock<IssueRepository>();
    repository.getAuthenticatedUserLogin.mockRejectedValue(rateLimitError());
    const deferred = jest.fn();
    const body = {
      actionId: 'action-2',
      pjcode: 'acme',
      title: 'Queued issue',
      body: 'Issue body',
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

  it('records a changed target and never sends the operation', async () => {
    const repository = mock<IssueRepository>();
    repository.getIssueByUrl.mockResolvedValue({ ...issue, status: 'Done' });
    const target = createConsoleRequestReplayTarget(contextFor(repository));
    const body = {
      action: 'approve_and_merge',
      prUrl: 'https://github.com/acme/portal/pull/1',
      issueUrl,
      projectItemId: 'PVTI_item',
      expectedStatusName: 'Todo',
      headSha: 'head-1',
      actionAt: '2026-12-20T00:00:00.000Z',
    };

    await expect(target.replayConsoleRequest('review', body)).rejects.toEqual(
      expect.any(SkippedWriteNotice),
    );
    expect(repository.approvePullRequest).not.toHaveBeenCalled();
  });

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

  it('queues a story write when project refresh is rate limited', async () => {
    const items: RateLimitQueuedWrite[] = [];
    const projectRepository = {
      getProject: jest.fn().mockRejectedValue(rateLimitError()),
      updateStoryList: jest.fn(),
    };
    const response = await handleStoryColor(
      contextFor(mock<IssueRepository>(), {
        resolveProjectRepository: () => projectRepository,
      }),
      {
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        storyOptionId: 'todo',
        newColor: 'BLUE',
      },
    );

    expect(response.statusCode).toBe(200);
    expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
  });
});
