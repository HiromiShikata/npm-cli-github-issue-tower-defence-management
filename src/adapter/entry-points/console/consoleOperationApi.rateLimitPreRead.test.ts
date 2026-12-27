import { mock, type MockProxy } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  wrapWithRateLimitWriteQueue,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { createReadOnlyTokenRotatingIssueRepository } from './readOnlyTokenRotator';
import {
  handleComment,
  handleIssueBodyUpdate,
  handleIssueRename,
  handleReview,
  handleTriage,
  type ConsoleOperationContext,
} from './consoleOperationApi';

const issueUrl = 'https://github.com/acme/portal/issues/1';

const issue: Issue = {
  ...mock<Issue>(),
  url: issueUrl,
  org: 'acme',
  repo: 'portal',
  number: 1,
  title: 'Seen title',
  body: 'Seen body',
  labels: ['bug'],
  status: 'Todo',
  isPr: true,
  itemId: 'PVTI_item',
};

const project: Project = {
  ...mock<Project>(),
  id: 'PVT_project',
  url: 'https://github.com/orgs/acme/projects/1',
  status: {
    ...mock<Project['status']>(),
    statuses: [{ id: 'todo', name: 'Todo', color: 'GRAY', description: '' }],
  },
};

const queueFor = (items: RateLimitQueuedWrite[]): RateLimitWriteQueue => ({
  append: (item) => items.push(item),
  list: () => items,
  update: () => undefined,
  remove: () => undefined,
  deadLetter: () => undefined,
});

const contextFor = (repository: IssueRepository): ConsoleOperationContext => ({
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
});

type WritePreReadIssueRepository = IssueRepository & {
  getIssueByUrlForWritePreRead: (url: string) => Promise<Issue | null>;
};

const projectWithAgent = {
  ...project,
  agent: {
    name: 'Agent',
    fieldId: 'agent-field',
    options: [
      { id: 'agent-1', name: 'agent', color: 'GRAY' as const, description: '' },
    ],
  },
};

const contextWithProject = (
  repository: IssueRepository,
  configuredProject: Project,
): ConsoleOperationContext => ({
  ...contextFor(repository),
  resolveProject: async () => ({ pjcode: 'acme', project: configuredProject }),
});

const repositoriesFor = (
  methodName: 'updateIssueTitle' | 'updateIssueBody' | 'updateLabels',
): {
  ownerRepository: MockProxy<IssueRepository>;
  readOnlyRepository: MockProxy<IssueRepository>;
  queuedRepository: IssueRepository;
  queuedItems: RateLimitQueuedWrite[];
} => {
  const ownerRepository = mock<IssueRepository>();
  const readOnlyRepository = mock<IssueRepository>();
  readOnlyRepository.getIssueByUrl.mockResolvedValue(issue);
  ownerRepository.getIssueByUrl.mockImplementation(async () => {
    throw new GitHubRateLimitError(
      'owner token is rate limited',
      '2026-12-20T01:00:00.000Z',
    );
  });
  ownerRepository[methodName].mockImplementation(async () => {
    throw new GitHubRateLimitError(
      'owner token is rate limited',
      '2026-12-20T01:00:00.000Z',
    );
  });
  const rotatingRepository = createReadOnlyTokenRotatingIssueRepository(
    [readOnlyRepository],
    ownerRepository,
  );
  const queuedItems: RateLimitQueuedWrite[] = [];
  const queuedRepository = wrapWithRateLimitWriteQueue({
    target: rotatingRepository,
    methodNames: [methodName],
    tokenKey: issueUrl,
    queue: queueFor(queuedItems),
    now: () => new Date('2026-12-20T00:00:00.000Z'),
    log: () => undefined,
  });
  return {
    ownerRepository,
    readOnlyRepository,
    queuedRepository,
    queuedItems,
  };
};

describe('console write pre-reads when the owner token is rate limited', () => {
  it.each([
    {
      name: 'title',
      methodName: 'updateIssueTitle' as const,
      run: (context: ConsoleOperationContext) =>
        handleIssueRename(context, { issueUrl, newTitle: 'New title' }),
    },
    {
      name: 'body',
      methodName: 'updateIssueBody' as const,
      run: (context: ConsoleOperationContext) =>
        handleIssueBodyUpdate(context, { issueUrl, body: 'New body' }),
    },
  ])(
    'queues the $name write and returns the queued response using the read-only repository',
    async ({ methodName, run }) => {
      const {
        ownerRepository,
        readOnlyRepository,
        queuedRepository,
        queuedItems,
      } = repositoriesFor(methodName);

      const response = await run(contextFor(queuedRepository));

      expect(response).toMatchObject({
        statusCode: 200,
        body: { ok: true, queued: true },
      });
      expect(queuedItems).toHaveLength(1);
      expect(readOnlyRepository.getIssueByUrl).toHaveBeenCalledWith(issueUrl);
      expect(ownerRepository.getIssueByUrl).not.toHaveBeenCalled();
    },
  );

  it('queues the labels write and returns the queued response using the read-only repository', async () => {
    const {
      ownerRepository,
      readOnlyRepository,
      queuedRepository,
      queuedItems,
    } = repositoriesFor('updateLabels');
    readOnlyRepository.getProjectItemById.mockResolvedValue({
      projectId: project.id,
      itemId: issue.itemId,
      url: issueUrl,
      isPr: true,
    });

    const response = await handleReview(contextFor(queuedRepository), {
      action: 'unnecessary',
      pjcode: 'acme',
      nameWithOwner: 'acme/portal',
      prUrl: issueUrl,
      issueUrl,
      projectItemId: issue.itemId,
    });

    expect(response).toMatchObject({
      statusCode: 200,
      body: { ok: true, queued: true },
    });
    expect(queuedItems).toHaveLength(1);
    expect(readOnlyRepository.getIssueByUrl).toHaveBeenCalledWith(issueUrl);
    expect(ownerRepository.getIssueByUrl).not.toHaveBeenCalled();
  });
});

describe('console write pre-reads use the App read-token path', () => {
  it.each([
    {
      name: 'title',
      arrange: (repository: WritePreReadIssueRepository) =>
        handleIssueRename(contextFor(repository), {
          issueUrl,
          newTitle: 'New title',
        }),
      writeMethod: 'updateIssueTitle' as const,
    },
    {
      name: 'body',
      arrange: (repository: WritePreReadIssueRepository) =>
        handleIssueBodyUpdate(contextFor(repository), {
          issueUrl,
          body: 'New body',
        }),
      writeMethod: 'updateIssueBody' as const,
    },
    {
      name: 'labels',
      arrange: (repository: WritePreReadIssueRepository) =>
        handleReview(contextFor(repository), {
          action: 'unnecessary',
          pjcode: 'acme',
          nameWithOwner: 'acme/portal',
          prUrl: issueUrl,
          issueUrl,
          projectItemId: issue.itemId,
        }),
      writeMethod: 'updateLabels' as const,
    },
    {
      name: 'project field',
      arrange: (repository: WritePreReadIssueRepository) =>
        handleTriage(contextWithProject(repository, projectWithAgent), {
          action: 'set_agent',
          issueUrl,
          projectItemId: issue.itemId,
          agentOptionId: 'agent-1',
          pjcode: 'acme',
        }),
      writeMethod: 'setIssueAgentField' as const,
    },
  ])(
    'reads the issue for $name through getIssueByUrlForWritePreRead',
    async ({ arrange }) => {
      const repository = mock<WritePreReadIssueRepository>();
      repository.getIssueByUrl.mockResolvedValue(issue);
      repository.getIssueByUrlForWritePreRead.mockResolvedValue(issue);
      repository.getProjectItemById.mockResolvedValue({
        projectId: project.id,
        itemId: issue.itemId,
        url: issueUrl,
        isPr: true,
      });

      await arrange(repository);

      expect(repository.getIssueByUrlForWritePreRead).toHaveBeenCalledWith(
        issueUrl,
      );
      expect(repository.getIssueByUrl).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      name: 'title',
      methodName: 'updateIssueTitle' as const,
      run: (repository: WritePreReadIssueRepository) =>
        handleIssueRename(contextFor(repository), {
          issueUrl,
          newTitle: 'New title',
        }),
    },
    {
      name: 'body',
      methodName: 'updateIssueBody' as const,
      run: (repository: WritePreReadIssueRepository) =>
        handleIssueBodyUpdate(contextFor(repository), {
          issueUrl,
          body: 'New body',
        }),
    },
    {
      name: 'labels',
      methodName: 'updateLabels' as const,
      run: (repository: WritePreReadIssueRepository) =>
        handleReview(contextFor(repository), {
          action: 'unnecessary',
          pjcode: 'acme',
          nameWithOwner: 'acme/portal',
          prUrl: issueUrl,
          issueUrl,
          projectItemId: issue.itemId,
        }),
    },
    {
      name: 'project field',
      methodName: 'setIssueAgentField' as const,
      run: (repository: WritePreReadIssueRepository) =>
        handleTriage(contextWithProject(repository, projectWithAgent), {
          action: 'set_agent',
          issueUrl,
          projectItemId: issue.itemId,
          agentOptionId: 'agent-1',
          pjcode: 'acme',
        }),
    },
    {
      name: 'labels',
      methodName: 'updateLabels' as const,
      run: (repository: WritePreReadIssueRepository) =>
        handleReview(contextFor(repository), {
          action: 'unnecessary',
          pjcode: 'acme',
          nameWithOwner: 'acme/portal',
          prUrl: issueUrl,
          issueUrl,
          projectItemId: issue.itemId,
        }),
    },
    {
      name: 'project field',
      methodName: 'setIssueAgentField' as const,
      run: (repository: WritePreReadIssueRepository) =>
        handleTriage(contextWithProject(repository, projectWithAgent), {
          action: 'set_agent',
          issueUrl,
          projectItemId: issue.itemId,
          agentOptionId: 'agent-1',
          pjcode: 'acme',
        }),
    },
  ])(
    'queues the $name write when every pre-read token is rate limited',
    async ({ methodName, run }) => {
      const repository = mock<WritePreReadIssueRepository>();
      repository.getIssueByUrl.mockResolvedValue(issue);
      repository.getIssueByUrlForWritePreRead.mockRejectedValue(
        new GitHubRateLimitError('all read tokens are rate limited'),
      );
      repository[methodName].mockRejectedValue(
        new GitHubRateLimitError('owner token is rate limited'),
      );
      repository.getProjectItemById.mockResolvedValue({
        projectId: project.id,
        itemId: issue.itemId,
        url: issueUrl,
        isPr: true,
      });
      repository.getProjectItemById.mockResolvedValue({
        projectId: project.id,
        itemId: issue.itemId,
        url: issueUrl,
        isPr: true,
      });
      const queuedItems: RateLimitQueuedWrite[] = [];
      const queuedRepository: WritePreReadIssueRepository =
        wrapWithRateLimitWriteQueue({
          target: repository,
          methodNames: [methodName],
          tokenKey: issueUrl,
          queue: queueFor(queuedItems),
          now: () => new Date('2026-12-20T00:00:00.000Z'),
          log: () => undefined,
        });

      const response = await run(queuedRepository);

      expect(response).toMatchObject({
        statusCode: 200,
        body: { ok: true, queued: true },
      });
      expect(repository.getIssueByUrlForWritePreRead).toHaveBeenCalledWith(
        issueUrl,
      );
      expect(queuedItems).toHaveLength(1);
    },
  );
});

test('does not reuse a rate-limited pre-read marker in a later request', async () => {
  const scopedIssueUrl = 'https://github.com/acme/portal/issues/77';
  const repository = mock<WritePreReadIssueRepository>();
  const normalIssue = { ...issue, url: scopedIssueUrl };
  const projectWithAwaitingWorkspace = {
    ...project,
    status: {
      ...project.status,
      statuses: [
        ...project.status.statuses,
        {
          id: 'awaiting-workspace',
          name: 'Awaiting workspace',
          color: 'GRAY' as const,
          description: '',
        },
      ],
    },
  };
  repository.getIssueByUrlForWritePreRead
    .mockRejectedValueOnce(
      new GitHubRateLimitError('all read tokens are rate limited'),
    )
    .mockRejectedValueOnce(
      new GitHubRateLimitError('all read tokens are rate limited'),
    )
    .mockResolvedValue(normalIssue);
  repository.getIssueByUrl
    .mockRejectedValueOnce(
      new GitHubRateLimitError('all read tokens are rate limited'),
    )
    .mockRejectedValueOnce(
      new GitHubRateLimitError('all read tokens are rate limited'),
    )
    .mockResolvedValue(normalIssue);
  repository.getProjectItemById.mockResolvedValue({
    projectId: project.id,
    itemId: issue.itemId,
    url: 'https://github.com/acme/portal/issues/999',
    isPr: false,
  });
  await handleReview(
    contextWithProject(repository, projectWithAwaitingWorkspace),
    {
      action: 'unnecessary',
      pjcode: 'acme',
      nameWithOwner: 'acme/portal',
      prUrl: scopedIssueUrl,
      issueUrl: scopedIssueUrl,
      projectItemId: issue.itemId,
    },
  );

  repository.updateLabels.mockClear();
  repository.updateStatus.mockClear();

  const response = await handleReview(
    contextWithProject(repository, projectWithAwaitingWorkspace),
    {
      action: 'unnecessary',
      pjcode: 'acme',
      nameWithOwner: 'acme/portal',
      prUrl: scopedIssueUrl,
      issueUrl: scopedIssueUrl,
      projectItemId: issue.itemId,
    },
  );

  expect(response).toEqual({
    statusCode: 403,
    body: {
      error: `url "${scopedIssueUrl}" is not the url of project item "${issue.itemId}"`,
    },
  });
  expect(repository.getProjectItemById).toHaveBeenCalledWith(issue.itemId);
  expect(repository.updateLabels).not.toHaveBeenCalled();
  expect(repository.updateStatus).not.toHaveBeenCalled();
});

describe('console writes with both pre-read repositories rate limited', () => {
  it.each([
    {
      name: 'title',
      methodName: 'updateIssueTitle' as const,
      run: (repository: WritePreReadIssueRepository) =>
        handleIssueRename(contextFor(repository), {
          issueUrl,
          newTitle: 'New title',
        }),
    },
    {
      name: 'body',
      methodName: 'updateIssueBody' as const,
      run: (repository: WritePreReadIssueRepository) =>
        handleIssueBodyUpdate(contextFor(repository), {
          issueUrl,
          body: 'New body',
        }),
    },
    {
      name: 'labels',
      methodName: 'updateLabels' as const,
      run: (repository: WritePreReadIssueRepository) =>
        handleReview(contextFor(repository), {
          action: 'unnecessary',
          pjcode: 'acme',
          nameWithOwner: 'acme/portal',
          prUrl: issueUrl,
          issueUrl,
          projectItemId: issue.itemId,
        }),
    },
    {
      name: 'project field',
      methodName: 'setIssueAgentField' as const,
      run: (repository: WritePreReadIssueRepository) =>
        handleTriage(contextWithProject(repository, projectWithAgent), {
          action: 'set_agent',
          issueUrl,
          projectItemId: issue.itemId,
          agentOptionId: 'agent-1',
          pjcode: 'acme',
        }),
    },
  ])(
    'keeps the $name write queued when both pre-read repositories are rate limited',
    async ({ methodName, run }) => {
      const repository = mock<WritePreReadIssueRepository>();
      repository.getIssueByUrl.mockRejectedValue(
        new GitHubRateLimitError('all read tokens are rate limited'),
      );
      repository.getIssueByUrlForWritePreRead.mockRejectedValue(
        new GitHubRateLimitError('all read tokens are rate limited'),
      );
      repository[methodName].mockRejectedValue(
        new GitHubRateLimitError('owner token is rate limited'),
      );
      const queuedItems: RateLimitQueuedWrite[] = [];
      const queuedRepository: WritePreReadIssueRepository =
        wrapWithRateLimitWriteQueue({
          target: repository,
          methodNames: [methodName],
          tokenKey: issueUrl,
          queue: queueFor(queuedItems),
          now: () => new Date('2026-12-20T00:00:00.000Z'),
          log: () => undefined,
        });

      await expect(run(queuedRepository)).resolves.toEqual({
        statusCode: 200,
        body: { ok: true, queued: true },
      });
      expect(queuedItems).toHaveLength(1);
      expect(repository.getIssueByUrlForWritePreRead).toHaveBeenCalledWith(
        issueUrl,
      );
      expect(repository.getIssueByUrl).toHaveBeenCalledWith(issueUrl);
    },
  );
});

describe('console comment writes rate limited on the owner token', () => {
  it('keeps the origin response shape while storing the comment in the queue', async () => {
    const repository = mock<IssueRepository>();
    repository.createCommentByUrl.mockRejectedValue(
      new GitHubRateLimitError(
        'HTTP 403 GitHub API rate limit exceeded',
        '2026-12-20T01:00:00.000Z',
      ),
    );
    const queuedItems: RateLimitQueuedWrite[] = [];
    const queuedRepository = wrapWithRateLimitWriteQueue({
      target: repository,
      methodNames: ['createCommentByUrl'],
      tokenKey: issueUrl,
      queue: queueFor(queuedItems),
      now: () => new Date('2026-12-20T00:00:00.000Z'),
      log: () => undefined,
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    const response = await handleComment(contextFor(queuedRepository), {
      pjcode: 'acme',
      url: issueUrl,
      body: 'Comment body',
    });

    consoleErrorSpy.mockRestore();
    expect(response).toEqual({
      statusCode: 200,
      body: {
        ok: false,
        error: 'HTTP 403 GitHub API rate limit exceeded',
        rateLimitResetAt: '2026-12-20T01:00:00.000Z',
      },
    });
    expect(queuedItems).toHaveLength(1);
  });
});
