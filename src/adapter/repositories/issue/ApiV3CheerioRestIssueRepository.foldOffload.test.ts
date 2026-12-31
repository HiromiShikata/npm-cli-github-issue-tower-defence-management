import { mock } from 'jest-mock-extended';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { Project } from '../../../domain/entities/Project';
import { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import { LocalStorageRepository } from '../LocalStorageRepository';
import { ProjectIssuesCacheRepository } from '../ProjectIssuesCacheRepository';
import { createInMemoryPendingPatchStore } from '../projectIssuesCacheTestHelper';
import { runFoldWithStorage } from '../projectIssuesCacheFoldWorker';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { RestIssueRepository } from './RestIssueRepository';
import type {
  GraphqlProjectItemRepository,
  ProjectItem,
} from './GraphqlProjectItemRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';

const project: Project = {
  id: 'PVT_fold_offload',
  url: 'https://github.com/users/example/projects/1',
  databaseId: 1,
  name: 'Fold offload board',
  status: { name: 'Status', fieldId: 'status', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};
const key = `allIssues-${project.id}`;
const now = '2026-12-31T12:00:00.000Z';
const previousFetch = '2026-01-01T00:00:00.000Z';

const buildItem = (number: number, title = 'Fetched issue'): ProjectItem => ({
  id: `item-${number}`,
  nameWithOwner: 'example/repo',
  number,
  title,
  state: 'OPEN',
  url: `https://github.com/example/repo/issues/${number}`,
  body: '',
  labels: [],
  assignees: [],
  createdAt: previousFetch,
  updatedAt: previousFetch,
  author: 'example',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  isRepoArchived: false,
  stateReason: null,
  customFields: [{ name: 'Status', value: 'Todo' }],
});

const buildRepository = (offload = true, issueCount = 1) => {
  const cache = mock<LocalStorageCacheRepository>();
  const store = createInMemoryPendingPatchStore();
  cache.withLock.mockImplementation((_key, fn) => fn());
  cache.getSingleFingerprint.mockResolvedValue(null);
  cache.appendPendingPatch.mockImplementation(store.appendPendingPatch);
  cache.listPendingPatches.mockImplementation(store.listPendingPatches);
  cache.removePendingPatches.mockImplementation(store.removePendingPatches);
  let stored: unknown = null;
  cache.getSingle.mockImplementation(async () => stored);
  cache.setSingle.mockImplementation(async (_key, value) => {
    stored = JSON.parse(JSON.stringify(value));
  });
  const graphql = mock<GraphqlProjectItemRepository>();
  const projects = mock<ProjectRepository>();
  projects.getProject.mockResolvedValue(project);
  const dates = mock<DateRepository>();
  dates.now.mockResolvedValue(new Date(now));
  const items = Array.from({ length: issueCount }, (_, index) =>
    buildItem(index + 1),
  );
  graphql.fetchProjectItems.mockResolvedValue({
    issues: items,
    inconsistencyMessage: null,
  });
  const repository = new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    graphql,
    cache,
    projects,
    dates,
    mock<LocalStorageRepository>(),
    'dummy',
    undefined,
    undefined,
    undefined,
    offload,
  );
  const seed = (title = 'Previously stored issue') => {
    const issues = items.map((item) =>
      repository.convertProjectItemToIssue({ ...item, title }),
    );
    stored = JSON.parse(
      JSON.stringify({
        lastFetchedAt: previousFetch,
        lastFullFetchAt: previousFetch,
        project,
        issues,
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: Object.fromEntries(
          items.map((item) => [item.id, item.updatedAt]),
        ),
      }),
    );
    return stored;
  };
  return { repository, cache, store, graphql, items, seed };
};

describe('console full-board fold offload', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('R1: records a console full-board result as pending patches without a caller-thread whole-cache write', async () => {
    const { repository, cache, store, graphql, seed } = buildRepository();
    seed();

    const result = await repository.getAllIssues(project.id);

    expect(graphql.fetchProjectItems).toHaveBeenCalledWith(project.id);
    expect(result.issues[0].title).toBe('Fetched issue');
    expect(cache.setSingle).not.toHaveBeenCalled();
    expect((await store.listPendingPatches(key))?.length).toBeGreaterThan(0);
  });

  it('R2: does not rewrite or append patches for identical full-board content', async () => {
    const { repository, cache, store, graphql, seed } = buildRepository();
    seed('Fetched issue');

    const result = await repository.getAllIssues(project.id);

    expect(graphql.fetchProjectItems).toHaveBeenCalledTimes(1);
    expect(result.issues).toHaveLength(1);
    expect(cache.setSingle).not.toHaveBeenCalled();
    expect(await store.listPendingPatches(key)).toEqual([]);
  });

  it('R3: preserves a Status write made while an older full-board read is in flight after folding', async () => {
    const { repository, cache, graphql, items, seed } = buildRepository();
    seed();
    let completeFetch!: (value: {
      issues: ProjectItem[];
      inconsistencyMessage: null;
    }) => void;
    let markFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    graphql.fetchProjectItems.mockImplementationOnce(() => {
      markFetchStarted();
      return new Promise((resolve) => {
        completeFetch = resolve;
      });
    });
    const reading = repository.getAllIssues(project.id);
    await fetchStarted;
    await repository['applyIssueFieldsToLaterReads'](project.id, 'item-1', {
      status: 'Blocked',
    });
    expect(await cache.getSingle(key)).toMatchObject({
      issues: [expect.objectContaining({ status: 'Blocked' })],
    });
    completeFetch({ issues: items, inconsistencyMessage: null });
    await reading;
    await runFoldWithStorage(cache, key);

    expect(await new ProjectIssuesCacheRepository(cache).read(project.id))
      .toMatchObject({
        issues: [expect.objectContaining({ itemId: 'item-1', status: 'Blocked' })],
      });
  });

  it('R4: keeps the previous cache and logs the board and append failure then persists on the next sync', async () => {
    const { repository, cache, store, seed } = buildRepository();
    const previous = seed();
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
    cache.appendPendingPatch.mockRejectedValueOnce(new Error('disk full'));

    await repository.getAllIssues(project.id);

    expect(await cache.getSingle(key)).toEqual(previous);
    expect(await store.listPendingPatches(key)).toEqual([]);
    const messages = errorLog.mock.calls
      .flat()
      .map((value: unknown) => String(value))
      .join(' ');
    expect(messages).toContain(project.id);
    expect(messages).toContain('disk full');

    await repository.getAllIssues(project.id, { refresh: true });
    expect((await store.listPendingPatches(key))?.length).toBeGreaterThan(0);
    await runFoldWithStorage(cache, key);
    expect(await cache.getSingle(key)).toMatchObject({
      issues: [expect.objectContaining({ title: 'Fetched issue' })],
    });
  });

  it('R5: keeps the inline main-thread full write for CLI and scheduled repositories', async () => {
    const { repository, cache, store, seed } = buildRepository(false);
    seed();

    await repository.getAllIssues(project.id);

    expect(cache.setSingle).toHaveBeenCalledTimes(1);
    expect(cache.setSingle).toHaveBeenCalledWith(key, expect.objectContaining({
      issues: [expect.objectContaining({ title: 'Fetched issue' })],
    }));
    expect(await store.listPendingPatches(key)).toEqual([]);
  });

  it('R6: console production constructor offloads 3000 issues in pending batches of at most 500', async () => {
    const { repository, cache, store, graphql, seed } = buildRepository(true, 3000);
    seed();

    const result = await repository.getAllIssues(project.id);

    expect(graphql.fetchProjectItems).toHaveBeenCalledTimes(1);
    expect(result.issues).toHaveLength(3000);
    expect(cache.setSingle).not.toHaveBeenCalled();
    const pending = await store.listPendingPatches(key);
    expect(pending).toHaveLength(6);
    const payloadIssues = (payload: unknown): unknown[] => {
      if (typeof payload !== 'object' || payload === null ||
          !('issues' in payload) || !Array.isArray(payload.issues)) {
        throw new Error('Expected an issue batch in each pending patch');
      }
      return payload.issues;
    };
    for (const [, payload] of cache.appendPendingPatch.mock.calls) {
      expect(payloadIssues(payload).length).toBeLessThanOrEqual(500);
    }
    expect(pending?.flatMap(({ payload }) => payloadIssues(payload)))
      .toHaveLength(3000);
  });
});
