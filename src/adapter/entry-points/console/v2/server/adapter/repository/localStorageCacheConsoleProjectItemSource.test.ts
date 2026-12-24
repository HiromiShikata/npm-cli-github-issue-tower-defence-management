import type { CachedProjectIssues } from '../../../../../../repositories/ProjectIssuesCacheRepository';
import type { Project } from '../../../../../../../domain/entities/Project';
import type { Issue } from '../../../../../../../domain/entities/Issue';
import { createLocalStorageCacheConsoleProjectItemSource } from './localStorageCacheConsoleProjectItemSource';

const createIssue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'owner/repo',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status: null,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/owner/repo/issues/1',
  assignees: [],
  labels: [],
  org: 'owner',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-23T00:00:00.000Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  ...overrides,
});

const project: Project = {
  id: 'project-id',
  url: 'https://github.com/users/owner/projects/1',
  databaseId: 1,
  name: 'Project',
  status: {
    name: 'Status',
    fieldId: 'status-field-id',
    statuses: [],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const cached = (
  issues: Issue[],
  itemUpdatedAtByItemId: Record<string, string>,
): CachedProjectIssues => ({
  lastFetchedAt: '2026-12-24T00:00:00.000Z',
  lastFullFetchAt: '2026-12-24T00:00:00.000Z',
  project,
  issues,
  storyIssueUrlByOptionName: {},
  storyOptions: [],
  itemUpdatedAtByItemId,
});

describe('createLocalStorageCacheConsoleProjectItemSource', () => {
  it('returns unknownProject without reading when project resolution returns null', async () => {
    const read = jest.fn(async () => cached([], {}));
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => null,
      projectIssuesCacheReader: { read },
    });

    await expect(source.readCurrent('UMINO-1')).resolves.toEqual({
      kind: 'unknownProject',
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('returns unknownProject when the cache is absent', async () => {
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: { read: async () => null },
    });

    await expect(source.readCurrent('UMINO-1')).resolves.toEqual({
      kind: 'unknownProject',
    });
  });

  it('maps cached issues in order to project items', async () => {
    const issues = [
      createIssue({
        itemId: 'pr-1',
        isPr: true,
        number: 10,
        title: 'Pull request',
        status: null,
        storyOptionId: undefined,
        agent: undefined,
        nextActionDate: new Date('2026-12-24T23:30:00Z'),
        nextActionHour: 23,
      }),
      createIssue({
        itemId: 'issue-2',
        isPr: false,
        number: 2,
        title: 'Issue two',
        status: 'Done',
        storyOptionId: null,
        nextActionDate: null,
      }),
    ];
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: {
        read: async () =>
          cached(issues, {
            'pr-1': '2026-12-24T12:00:00.000Z',
            'issue-2': '2026-12-24T13:00:00.000Z',
          }),
      },
    });

    await expect(source.readCurrent('UMINO-1')).resolves.toEqual({
      kind: 'found',
      projectItems: [
        {
          projectItemId: 'pr-1',
          kind: 'PullRequest',
          number: 10,
          title: 'Pull request',
          status: '',
          storyOptionId: null,
          agent: null,
          nextActionDate: '2026-12-24',
          nextActionHour: 23,
          updatedAt: '2026-12-24T12:00:00.000Z',
        },
        {
          projectItemId: 'issue-2',
          kind: 'Issue',
          number: 2,
          title: 'Issue two',
          status: 'Done',
          storyOptionId: null,
          agent: null,
          nextActionDate: null,
          nextActionHour: null,
          updatedAt: '2026-12-24T13:00:00.000Z',
        },
      ],
    });
  });

  it('rejects when an issue has no updatedAt cache entry', async () => {
    const itemId = 'missing-updated-at';
    const source = createLocalStorageCacheConsoleProjectItemSource({
      resolveProjectId: async () => 'project-1',
      projectIssuesCacheReader: {
        read: async () => cached([createIssue({ itemId })], {}),
      },
    });

    await expect(source.readCurrent('UMINO-1')).rejects.toThrow(itemId);
  });
});
