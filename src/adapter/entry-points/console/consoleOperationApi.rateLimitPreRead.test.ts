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
  handleIssueBodyUpdate,
  handleIssueRename,
  handleReview,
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
