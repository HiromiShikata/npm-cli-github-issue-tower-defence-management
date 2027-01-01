import { mock } from 'jest-mock-extended';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import type { RestIssueRepository } from './RestIssueRepository';
import type { Project } from '../../../domain/entities/Project';
import type { Issue } from '../../../domain/entities/Issue';
import type { ProjectIssuesCacheDependencies } from '../ProjectIssuesCacheRepository';
import { buildConsoleListRows } from '../../../adapter/entry-points/console/ui/src/features/console/logic/grouping';
import type { ConsoleListItem } from '../../../adapter/entry-points/console/ui/src/features/console/logic/types';

const project: Project & { story: NonNullable<Project['story']> } = {
  id: 'project-id',
  url: 'https://github.com/orgs/example/projects/1',
  databaseId: 1,
  name: 'Example project',
  status: { name: 'Status', fieldId: 'status-field', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'Story',
    fieldId: 'story-field',
    databaseId: 2,
    stories: [
      {
        id: 'story-a-id',
        name: 'Story A',
        color: 'GRAY',
        description: '',
      },
      {
        id: 'story-b-id',
        name: 'Story B',
        color: 'BLUE',
        description: '',
      },
    ],
    workflowManagementStory: { id: 'workflow-story-id', name: 'Workflow' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const cachedIssue = (story: string | null, storyOptionId?: string): Issue => ({
  nameWithOwner: 'example/repository',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status: 'Todo',
  story,
  ...(storyOptionId === undefined ? {} : { storyOptionId }),
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/example/repository/issues/1',
  assignees: [],
  labels: [],
  org: 'example',
  repo: 'repository',
  body: '',
  itemId: 'item-id',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const isCachedIssue = (value: unknown): value is Issue =>
  typeof value === 'object' &&
  value !== null &&
  'itemId' in value &&
  'story' in value;

const buildCache = (issue: Issue) => {
  let raw: unknown = {
    lastFetchedAt: '2026-01-01T00:00:00.000Z',
    lastFullFetchAt: '2026-01-01T00:00:00.000Z',
    project,
    issues: [issue],
    storyIssueUrlByOptionName: {},
    storyOptions: [],
    itemUpdatedAtByItemId: {},
  };
  const cache = mock<ProjectIssuesCacheDependencies>();
  cache.getSingle.mockImplementation(async () => raw);
  cache.getSingleFingerprint.mockResolvedValue(null);
  cache.setSingle.mockImplementation(async (_key, value) => {
    raw = value;
  });
  cache.withLock.mockImplementation(async (_key, fn) => fn());
  cache.appendPendingPatch.mockResolvedValue('pending-patch');
  cache.listPendingPatches.mockResolvedValue([]);
  cache.removePendingPatches.mockResolvedValue(undefined);
  return { cache, read: () => raw };
};

const buildRepository = (cache: ProjectIssuesCacheDependencies) =>
  new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    (() => {
      const repository = mock<GraphqlProjectItemRepository>();
      repository.updateProjectField.mockResolvedValue('applied');
      return repository;
    })(),
    cache,
    mock<ProjectRepository>(),
    mock<DateRepository>(),
    mock<LocalStorageRepository>(),
  );

const toConsoleListItem = (issue: Issue): ConsoleListItem => ({
  number: issue.number,
  title: issue.title,
  url: issue.url,
  repo: issue.repo,
  nameWithOwner: issue.nameWithOwner,
  projectItemId: issue.itemId,
  itemId: issue.itemId,
  isPr: issue.isPr,
  story: issue.story ?? '',
  storyOptionId: issue.storyOptionId,
  status: issue.status,
  agent: issue.agent,
  nextActionDate: issue.nextActionDate?.toISOString() ?? null,
  nextActionHour: issue.nextActionHour,
  dependedIssueUrls: issue.dependedIssueUrls,
  labels: issue.labels,
  createdAt: issue.createdAt.toISOString(),
  relatedOpenPullRequestUrls: [],
  isClosed: issue.isClosed,
});

describe('ApiV3CheerioRestIssueRepository.updateStory cache fields', () => {
  test.each([
    {
      description: 'writes the Story option ID for an issue with no Story',
      initialIssue: cachedIssue(null),
      expectedStory: 'Story B',
      expectedStoryOptionId: 'story-b-id',
    },
    {
      description: 'replaces the previous Story option ID when moving stories',
      initialIssue: cachedIssue('Story A', 'story-a-id'),
      expectedStory: 'Story B',
      expectedStoryOptionId: 'story-b-id',
    },
  ])(
    '$description',
    async ({ initialIssue, expectedStory, expectedStoryOptionId }) => {
      const cache = buildCache(initialIssue);
      const repository = buildRepository(cache.cache);

      await repository.updateStory(project, initialIssue, 'story-b-id');

      const stored = cache.read();
      if (
        typeof stored !== 'object' ||
        stored === null ||
        !('issues' in stored)
      ) {
        throw new Error('expected the cache body to contain issues');
      }
      const storedIssues = stored.issues;
      if (!Array.isArray(storedIssues)) throw new Error('expected issue array');
      expect(storedIssues[0]).toMatchObject({
        story: expectedStory,
        storyOptionId: expectedStoryOptionId,
      });
    },
  );

  it('keeps the GitHub Story mutation payload unchanged', async () => {
    const cache = buildCache(cachedIssue(null));
    const graphql = mock<GraphqlProjectItemRepository>();
    graphql.updateProjectField.mockResolvedValue('applied');
    const repository = new ApiV3CheerioRestIssueRepository(
      mock<ApiV3IssueRepository>(),
      mock<RestIssueRepository>(),
      graphql,
      cache.cache,
      mock<ProjectRepository>(),
      mock<DateRepository>(),
      mock<LocalStorageRepository>(),
    );

    await repository.updateStory(project, cachedIssue(null), 'story-b-id');

    expect(graphql.updateProjectField).toHaveBeenCalledWith(
      'project-id',
      'story-field',
      'item-id',
      { singleSelectOptionId: 'story-b-id' },
    );
  });

  it('groups the real cache output with an existing Story option entry', async () => {
    const cache = buildCache(cachedIssue(null));
    const repository = buildRepository(cache.cache);

    await repository.updateStory(project, cachedIssue(null), 'story-b-id');

    const stored = cache.read();
    if (
      typeof stored !== 'object' ||
      stored === null ||
      !('issues' in stored) ||
      !Array.isArray(stored.issues)
    ) {
      throw new Error('expected the cache body to contain issues');
    }
    const storedIssues: unknown = stored.issues;
    if (!Array.isArray(storedIssues)) throw new Error('expected issue array');
    const cachedUpdatedIssue: unknown = storedIssues[0];
    if (!isCachedIssue(cachedUpdatedIssue))
      throw new Error('expected a cached issue');
    const existingCacheIssue = cachedIssue('Story B', 'story-b-id');
    const rows = buildConsoleListRows(
      [cachedUpdatedIssue, existingCacheIssue].map(toConsoleListItem),
      {},
      ['Story B'],
    );
    const headings = rows.filter((row) => row.kind === 'group-header');

    expect(headings).toEqual([
      expect.objectContaining({
        story: 'Story B',
        count: 2,
      }),
    ]);
  });
});
