import { ProjectIssuesCacheRepository } from './ProjectIssuesCacheRepository';
import { withInMemoryPendingPatches } from './projectIssuesCacheTestHelper';
import { Issue } from '../../domain/entities/Issue';
import { Project } from '../../domain/entities/Project';

const projectId = 'PVT_project123';

const project: Project = {
  id: projectId,
  url: 'https://github.com/users/example/projects/1',
  databaseId: 1,
  name: 'Project',
  status: { name: 'Status', fieldId: 'status', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const dateFields = [
  'createdAt',
  'updatedAt',
  'completionDate50PercentConfidence',
  'lastCommentUpdatedAt',
  'statusEnteredAt',
  'nextActionDate',
] as const;

const buildIssue = (itemId: string, title: string): Issue => ({
  nameWithOwner: 'example/repo',
  number: 1,
  title,
  state: 'OPEN',
  status: 'Todo',
  story: null,
  nextActionDate: new Date('2026-02-06T00:00:00.000Z'),
  nextActionHour: 9,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: new Date('2026-02-02T00:00:00.000Z'),
  url: 'https://github.com/example/repo/issues/1',
  assignees: [],
  labels: [],
  org: 'example',
  repo: 'repo',
  body: '',
  itemId,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-02-01T00:00:00.000Z'),
  updatedAt: new Date('2026-02-03T00:00:00.000Z'),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  lastCommentUpdatedAt: new Date('2026-02-04T00:00:00.000Z'),
  statusEnteredAt: new Date('2026-02-05T00:00:00.000Z'),
});

const asStoredIssue = (issue: Issue): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(issue).map(([name, value]) => [
      name,
      value instanceof Date ? value.toISOString() : value,
    ]),
  );

describe('ProjectIssuesCacheRepository.replaceIssue during a fetch', () => {
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test.each([
    {
      name: 'replaces an issue already on the board',
      itemId: 'item-existing',
      initialIssues: [asStoredIssue(buildIssue('item-existing', 'old'))],
      fetchedIssues: [buildIssue('item-existing', 'fetched')],
    },
    {
      name: 'adds a replaced issue that was not on the board',
      itemId: 'item-new',
      initialIssues: [],
      fetchedIssues: [],
    },
  ])(
    '$name and preserves Date fields',
    async ({ itemId, initialIssues, fetchedIssues }) => {
      jest.useFakeTimers();
      const stored = {
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project,
        issues: initialIssues,
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      };
      const cache = new Map<string, unknown>([
        [`allIssues-${projectId}`, stored],
      ]);
      const dependencies = withInMemoryPendingPatches({
        getSingle: async (key: string) => cache.get(key) ?? null,
        setSingle: async (key: string, value: unknown) => {
          cache.set(key, value);
        },
        withLock: async (_key, fn) => fn(),
      });
      const repository = new ProjectIssuesCacheRepository(dependencies);

      const pendingBeforeFetch = await repository.withoutLock(
        projectId,
        (session) => session.readRawWithStoredItemIds(),
      );
      const cached = await repository.read(projectId);
      if (cached === null) throw new Error('expected seeded cache');

      await repository.replaceIssue(
        projectId,
        buildIssue(itemId, 'replaced while fetching'),
        'deferred',
      );

      const returned = await repository.withoutLock(
        projectId,
        async (session) => {
          await session.read();
          return session.reapplyChangesMadeSince(
            { ...cached, issues: fetchedIssues },
            pendingBeforeFetch.pendingFileNames,
          );
        },
      );
      const returnedIssue = returned.issues.find(
        (issue) => issue.itemId === itemId,
      );

      expect(returnedIssue).toBeDefined();
      for (const dateField of dateFields) {
        const value = returnedIssue?.[dateField];
        if (value !== null && value !== undefined)
          expect(value).toBeInstanceOf(Date);
      }
    },
  );
});
