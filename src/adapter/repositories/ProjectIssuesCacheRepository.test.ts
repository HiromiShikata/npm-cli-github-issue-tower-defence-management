const mockPost = jest.fn();

jest.mock('ky', () => ({
  default: {
    post: mockPost,
    get: jest.fn(),
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
    extend: jest.fn(),
    create: jest.fn(),
    stop: jest.fn(),
  },
  __esModule: true,
}));

import { mock } from 'jest-mock-extended';
import {
  ProjectIssuesCacheDependencies,
  ProjectIssuesCacheRepository,
  deserializeItemUpdatedAtByItemId,
  deserializeStoryOptions,
} from './ProjectIssuesCacheRepository';
import { withInMemoryPendingPatches } from './projectIssuesCacheTestHelper';
import { Issue } from '../../domain/entities/Issue';
import { GraphqlProjectRepository } from './GraphqlProjectRepository';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import { ApiV3CheerioRestIssueRepository } from './issue/ApiV3CheerioRestIssueRepository';
import { ApiV3IssueRepository } from './issue/ApiV3IssueRepository';
import { RestIssueRepository } from './issue/RestIssueRepository';
import { GraphqlProjectItemRepository } from './issue/GraphqlProjectItemRepository';
import { ProjectRepository } from '../../domain/usecases/adapter-interfaces/ProjectRepository';
import { DateRepository } from '../../domain/usecases/adapter-interfaces/DateRepository';
import { FieldOption, Project } from '../../domain/entities/Project';
import { restoreIssueDateFields } from './ProjectIssuesCacheRepository';

const projectId = 'PVT_project123';
const storyFieldId = 'PVTSSF_story';
const statusFieldId = 'PVTSSF_status';

const cachedProject: Project = {
  id: projectId,
  url: 'https://github.com/users/owner/projects/49',
  databaseId: 1,
  name: 'A project',
  status: {
    name: 'Status',
    fieldId: statusFieldId,
    statuses: [{ id: 'st1', name: 'Todo', color: 'GRAY', description: '' }],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'story',
    fieldId: storyFieldId,
    databaseId: 2,
    stories: [
      { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
    ],
    workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const savedStoryOptions: FieldOption[] = [
  { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
  {
    id: 'newStoryId1',
    name: 'New Feature Request',
    color: 'RED',
    description: '',
  },
];

const buildSharedCache = (): Pick<
  LocalStorageCacheRepository,
  'getLatest' | 'set'
> &
  ProjectIssuesCacheDependencies => {
  const store = new Map<string, unknown>();
  return {
    getLatest: async () => null,
    set: async () => undefined,
    ...withInMemoryPendingPatches({
      getSingle: async (key: string) => store.get(key) ?? null,
      setSingle: async (key: string, value: unknown) => {
        store.set(key, value);
      },
      withLock: async (_key, fn) => fn(),
    }),
  };
};

const wait = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const buildRacyCacheWithRealLock = (): ProjectIssuesCacheDependencies => {
  const store = new Map<string, string>();
  const lockTailByKey = new Map<string, Promise<unknown>>();
  return withInMemoryPendingPatches({
    getSingle: async (key: string) => {
      await wait(20);
      const stored = store.get(key);
      if (stored === undefined) return null;
      const parsed: unknown = JSON.parse(stored);
      return parsed;
    },
    setSingle: async (key: string, value: unknown) => {
      await wait(20);
      store.set(key, JSON.stringify(value));
    },
    withLock: <T>(key: string, fn: () => Promise<T>): Promise<T> => {
      const previousTail = lockTailByKey.get(key) ?? Promise.resolve();
      const runResult = previousTail.then(fn, fn);
      lockTailByKey.set(
        key,
        runResult.then(
          () => undefined,
          () => undefined,
        ),
      );
      return runResult;
    },
  });
};

const buildIssueRepository = (
  cache: ProjectIssuesCacheDependencies,
  localStorageRepository: LocalStorageRepository,
): ApiV3CheerioRestIssueRepository =>
  new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    mock<GraphqlProjectItemRepository>(),
    cache,
    mock<ProjectRepository>(),
    mock<DateRepository>(),
    localStorageRepository,
    'dummy',
  );

const seedCache = async (
  cache: ProjectIssuesCacheDependencies,
): Promise<void> => {
  await new ProjectIssuesCacheRepository(cache).withLock(
    projectId,
    async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      });
    },
  );
};

describe('project issues cache shared by the project repository and the issue repository', () => {
  const localStorageRepository = new LocalStorageRepository();

  beforeEach(() => {
    mockPost.mockReset();
  });

  it('serves the story options written by updateStoryList to the issue repository reader', async () => {
    const cache = buildSharedCache();
    await seedCache(cache);
    mockPost.mockReturnValueOnce({
      json: jest.fn().mockResolvedValue({
        data: {
          updateProjectV2Field: {
            projectV2Field: { options: savedStoryOptions },
          },
        },
      }),
    });
    const projectRepository = new GraphqlProjectRepository(
      localStorageRepository,
      'dummy',
      cache,
    );

    await projectRepository.updateStoryList(cachedProject, [
      { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
      { id: null, name: 'New Feature Request', color: 'RED', description: '' },
    ]);

    const project = await buildIssueRepository(
      cache,
      localStorageRepository,
    ).getCachedProject(projectId);

    expect(project?.story?.stories).toEqual(savedStoryOptions);
  });

  it('leaves the cached issues and the fetch timestamps untouched when it writes the story options through', async () => {
    const cache = buildSharedCache();
    await seedCache(cache);
    mockPost.mockReturnValueOnce({
      json: jest.fn().mockResolvedValue({
        data: {
          updateProjectV2Field: {
            projectV2Field: { options: savedStoryOptions },
          },
        },
      }),
    });
    const projectRepository = new GraphqlProjectRepository(
      localStorageRepository,
      'dummy',
      cache,
    );

    await projectRepository.updateStoryList(cachedProject, [
      { id: null, name: 'New Feature Request', color: 'RED', description: '' },
    ]);

    const cached = await new ProjectIssuesCacheRepository(cache).read(
      projectId,
    );

    expect(cached?.lastFetchedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(cached?.lastFullFetchAt).toBe('2026-01-01T00:00:00.000Z');
    expect(cached?.issues).toEqual([]);
    expect(cached?.project.status.statuses).toEqual(
      cachedProject.status.statuses,
    );
  });

  it('serves the status options written by updateStatusList to the issue repository reader', async () => {
    const savedStatusOptions: FieldOption[] = [
      { id: 'st1', name: 'Todo', color: 'GRAY', description: '' },
      { id: 'st2', name: 'In Progress', color: 'BLUE', description: '' },
    ];
    const cache = buildSharedCache();
    await seedCache(cache);
    mockPost.mockReturnValueOnce({
      json: jest.fn().mockResolvedValue({
        data: {
          updateProjectV2Field: {
            projectV2Field: { options: savedStatusOptions },
          },
        },
      }),
    });
    const projectRepository = new GraphqlProjectRepository(
      localStorageRepository,
      'dummy',
      cache,
    );

    await projectRepository.updateStatusList(cachedProject, [
      { id: 'st1', name: 'Todo', color: 'GRAY', description: '' },
      { id: null, name: 'In Progress', color: 'BLUE', description: '' },
    ]);

    const project = await buildIssueRepository(
      cache,
      localStorageRepository,
    ).getCachedProject(projectId);

    expect(project?.status.statuses).toEqual(savedStatusOptions);
  });
});

describe('ProjectIssuesCacheRepository storyIssueUrlByOptionName', () => {
  it('preserves storyIssueUrlByOptionName through a write-read round-trip', async () => {
    const cache = buildSharedCache();
    const repo = new ProjectIssuesCacheRepository(cache);
    const map = {
      'umino / analyze exhibition #12490':
        'https://github.com/HiromiShikata/test-secretary-repo/issues/100',
      'regular / workflow improvement':
        'https://github.com/HiromiShikata/test-secretary-repo/issues/200',
    };

    await repo.withLock(projectId, async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [],
        storyIssueUrlByOptionName: map,
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      });
    });

    const result = await repo.read(projectId);

    expect(result?.storyIssueUrlByOptionName).toEqual(map);
  });

  it('returns an empty map when the stored cache has no storyIssueUrlByOptionName field', async () => {
    const store = new Map<string, unknown>();
    store.set(`allIssues-${projectId}`, {
      lastFetchedAt: '2026-01-01T00:00:00.000Z',
      lastFullFetchAt: '2026-01-01T00:00:00.000Z',
      project: cachedProject,
      issues: [],
    });
    const legacyCache: Pick<
      LocalStorageCacheRepository,
      'getSingle' | 'setSingle' | 'withLock'
    > = {
      getSingle: async (key: string) => store.get(key) ?? null,
      setSingle: async (key: string, value: unknown) => {
        store.set(key, value);
      },
      withLock: async (_key, fn) => fn(),
    };
    const repo = new ProjectIssuesCacheRepository(
      withInMemoryPendingPatches(legacyCache),
    );

    const result = await repo.read(projectId);

    expect(result?.storyIssueUrlByOptionName).toEqual({});
  });
});

describe('ProjectIssuesCacheRepository itemUpdatedAtByItemId', () => {
  it('preserves itemUpdatedAtByItemId through a write-read round-trip', async () => {
    const cache = buildSharedCache();
    const repo = new ProjectIssuesCacheRepository(cache);
    const itemUpdatedAtByItemId = {
      PVTI_first: '2026-07-06T23:58:00.000Z',
      PVTI_second: '2026-07-07T00:10:00.000Z',
    };

    await repo.withLock(projectId, async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId,
      });
    });

    const result = await repo.read(projectId);

    expect(result?.itemUpdatedAtByItemId).toEqual(itemUpdatedAtByItemId);
  });

  it('returns an empty map when the stored cache has no itemUpdatedAtByItemId field', async () => {
    const store = new Map<string, unknown>();
    store.set(`allIssues-${projectId}`, {
      lastFetchedAt: '2026-01-01T00:00:00.000Z',
      lastFullFetchAt: '2026-01-01T00:00:00.000Z',
      project: cachedProject,
      issues: [],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
    });
    const legacyCache: Pick<
      LocalStorageCacheRepository,
      'getSingle' | 'setSingle' | 'withLock'
    > = {
      getSingle: async (key: string) => store.get(key) ?? null,
      setSingle: async (key: string, value: unknown) => {
        store.set(key, value);
      },
      withLock: async (_key, fn) => fn(),
    };
    const repo = new ProjectIssuesCacheRepository(
      withInMemoryPendingPatches(legacyCache),
    );

    const result = await repo.read(projectId);

    expect(result).not.toBeNull();
    expect(result?.itemUpdatedAtByItemId).toEqual({});
  });

  type ItemUpdatedAtByItemIdDeserializeCase = {
    storedCacheDescription: string;
    storedCache: object;
    expectedItemUpdatedAtByItemId: Record<string, string>;
  };

  const itemUpdatedAtByItemIdDeserializeCases: ItemUpdatedAtByItemIdDeserializeCase[] =
    [
      {
        storedCacheDescription: 'no itemUpdatedAtByItemId field',
        storedCache: {},
        expectedItemUpdatedAtByItemId: {},
      },
      {
        storedCacheDescription: 'a null itemUpdatedAtByItemId',
        storedCache: { itemUpdatedAtByItemId: null },
        expectedItemUpdatedAtByItemId: {},
      },
      {
        storedCacheDescription: 'a string itemUpdatedAtByItemId',
        storedCache: { itemUpdatedAtByItemId: 'not-a-record' },
        expectedItemUpdatedAtByItemId: {},
      },
      {
        storedCacheDescription: 'an array itemUpdatedAtByItemId',
        storedCache: { itemUpdatedAtByItemId: ['2026-07-07T00:10:00.000Z'] },
        expectedItemUpdatedAtByItemId: {},
      },
      {
        storedCacheDescription:
          'an itemUpdatedAtByItemId holding a non-string timestamp',
        storedCache: {
          itemUpdatedAtByItemId: {
            PVTI_first: '2026-07-07T00:10:00.000Z',
            PVTI_second: 1783382400000,
          },
        },
        expectedItemUpdatedAtByItemId: {},
      },
      {
        storedCacheDescription:
          'an itemUpdatedAtByItemId holding only string timestamps',
        storedCache: {
          itemUpdatedAtByItemId: {
            PVTI_first: '2026-07-06T23:58:00.000Z',
            PVTI_second: '2026-07-07T00:10:00.000Z',
          },
        },
        expectedItemUpdatedAtByItemId: {
          PVTI_first: '2026-07-06T23:58:00.000Z',
          PVTI_second: '2026-07-07T00:10:00.000Z',
        },
      },
    ];

  it.each(itemUpdatedAtByItemIdDeserializeCases)(
    'deserializeItemUpdatedAtByItemId reads a stored cache with $storedCacheDescription',
    ({ storedCache, expectedItemUpdatedAtByItemId }) => {
      expect(deserializeItemUpdatedAtByItemId(storedCache)).toEqual(
        expectedItemUpdatedAtByItemId,
      );
    },
  );
});

describe('ProjectIssuesCacheRepository storyOptions', () => {
  it('preserves storyOptions through a write-read round-trip', async () => {
    const cache = buildSharedCache();
    const repo = new ProjectIssuesCacheRepository(cache);
    const options = [
      { name: 'First Story', description: 'The first story description' },
      { name: 'regular / workflow improvement', description: 'Workflow tasks' },
    ];

    await repo.withLock(projectId, async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: options,
        itemUpdatedAtByItemId: {},
      });
    });

    const result = await repo.read(projectId);

    expect(result?.storyOptions).toEqual(options);
  });

  it('returns empty array when the stored cache has no storyOptions field', async () => {
    const store = new Map<string, unknown>();
    store.set(`allIssues-${projectId}`, {
      lastFetchedAt: '2026-01-01T00:00:00.000Z',
      lastFullFetchAt: '2026-01-01T00:00:00.000Z',
      project: cachedProject,
      issues: [],
    });
    const legacyCache: Pick<
      LocalStorageCacheRepository,
      'getSingle' | 'setSingle' | 'withLock'
    > = {
      getSingle: async (key: string) => store.get(key) ?? null,
      setSingle: async (key: string, value: unknown) => {
        store.set(key, value);
      },
      withLock: async (_key, fn) => fn(),
    };
    const repo = new ProjectIssuesCacheRepository(
      withInMemoryPendingPatches(legacyCache),
    );

    const result = await repo.read(projectId);

    expect(result?.storyOptions).toEqual([]);
  });

  it('syncs storyOptions when updateFieldOptions is called for the story field', async () => {
    const cache = buildSharedCache();
    const repo = new ProjectIssuesCacheRepository(cache);
    await repo.withLock(projectId, async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: [{ name: 'First Story', description: '' }],
        itemUpdatedAtByItemId: {},
      });
    });
    const updatedOptions: FieldOption[] = [
      {
        id: 'story1',
        name: 'First Story',
        color: 'BLUE',
        description: 'Updated description',
      },
      {
        id: 'story2',
        name: 'New Story',
        color: 'GREEN',
        description: 'A new story',
      },
    ];

    await repo.updateFieldOptions(projectId, storyFieldId, updatedOptions);

    const result = await repo.read(projectId);
    expect(result?.storyOptions).toEqual([
      { name: 'First Story', description: 'Updated description' },
      { name: 'New Story', description: 'A new story' },
    ]);
  });

  it('leaves storyOptions unchanged when updateFieldOptions is called for a non-story field', async () => {
    const cache = buildSharedCache();
    const repo = new ProjectIssuesCacheRepository(cache);
    const originalStoryOptions = [
      { name: 'First Story', description: 'original' },
    ];
    await repo.withLock(projectId, async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: originalStoryOptions,
        itemUpdatedAtByItemId: {},
      });
    });
    const newStatusOptions: FieldOption[] = [
      { id: 'st1', name: 'Todo', color: 'GRAY', description: '' },
      { id: 'st2', name: 'In Progress', color: 'BLUE', description: '' },
    ];

    await repo.updateFieldOptions(projectId, statusFieldId, newStatusOptions);

    const result = await repo.read(projectId);
    expect(result?.storyOptions).toEqual(originalStoryOptions);
  });

  it('deserializeStoryOptions returns empty array for object without storyOptions field', () => {
    expect(deserializeStoryOptions({})).toEqual([]);
  });
});

describe('ProjectIssuesCacheRepository removeIssueByItemId', () => {
  const buildIssueEntry = (itemId: string, url: string): Issue => ({
    nameWithOwner: 'o/r',
    url,
    title: 'title',
    number: 1,
    state: 'OPEN',
    labels: [],
    assignees: [],
    nextActionDate: null,
    nextActionHour: null,
    estimationMinutes: null,
    dependedIssueUrls: [],
    completionDate50PercentConfidence: null,
    status: null,
    story: null,
    org: 'o',
    repo: 'r',
    body: '',
    itemId,
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    author: '',
    closingIssueReferenceUrls: [],
    plainCrossRepoIssueReferenceUrls: [],
    agent: null,
    isRepoArchived: false,
    stateReason: null,
  });

  it('removes the issue with the matching itemId from the cache', async () => {
    const cache = buildSharedCache();
    const repo = new ProjectIssuesCacheRepository(cache);
    const issue1 = buildIssueEntry(
      'PVTI_keep',
      'https://github.com/o/r/issues/1',
    );
    const issue2 = buildIssueEntry(
      'PVTI_stale',
      'https://github.com/o/r/issues/2',
    );
    await repo.withLock(projectId, async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [issue1, issue2],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      });
    });

    await repo.removeIssueByItemId(projectId, 'PVTI_stale');

    const result = await repo.read(projectId);
    expect(result?.issues).toHaveLength(1);
    expect(result?.issues[0].itemId).toBe('PVTI_keep');
  });

  it('does nothing when the itemId is not in the cache', async () => {
    const cache = buildSharedCache();
    const repo = new ProjectIssuesCacheRepository(cache);
    const issue1 = buildIssueEntry(
      'PVTI_keep',
      'https://github.com/o/r/issues/1',
    );
    await repo.withLock(projectId, async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [issue1],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      });
    });

    await repo.removeIssueByItemId(projectId, 'PVTI_not_here');

    const result = await repo.read(projectId);
    expect(result?.issues).toHaveLength(1);
  });

  it('does nothing when the cache is absent', async () => {
    const cache = buildSharedCache();
    const repo = new ProjectIssuesCacheRepository(cache);

    await expect(
      repo.removeIssueByItemId(projectId, 'PVTI_stale'),
    ).resolves.toBeUndefined();
  });

  it('preserves other cache fields when removing an issue', async () => {
    const cache = buildSharedCache();
    const repo = new ProjectIssuesCacheRepository(cache);
    const issue1 = buildIssueEntry(
      'PVTI_keep',
      'https://github.com/o/r/issues/1',
    );
    const issue2 = buildIssueEntry(
      'PVTI_stale',
      'https://github.com/o/r/issues/2',
    );
    const storyOptions = [{ name: 'My Story', description: 'desc' }];
    await repo.withLock(projectId, async (session) => {
      await session.write({
        lastFetchedAt: '2026-06-01T00:00:00.000Z',
        lastFullFetchAt: '2026-05-01T00:00:00.000Z',
        project: cachedProject,
        issues: [issue1, issue2],
        storyIssueUrlByOptionName: {
          'My Story': 'https://github.com/o/r/issues/10',
        },
        storyOptions,
        itemUpdatedAtByItemId: {},
      });
    });

    await repo.removeIssueByItemId(projectId, 'PVTI_stale');

    const result = await repo.read(projectId);
    expect(result?.lastFetchedAt).toBe('2026-06-01T00:00:00.000Z');
    expect(result?.lastFullFetchAt).toBe('2026-05-01T00:00:00.000Z');
    expect(result?.storyOptions).toEqual(storyOptions);
  });

  it('deserializeStoryOptions returns empty array when storyOptions is not a valid array', () => {
    expect(deserializeStoryOptions({ storyOptions: 'not-an-array' })).toEqual(
      [],
    );
  });

  it('deserializeStoryOptions returns the array when storyOptions entries have name and description', () => {
    const raw = {
      storyOptions: [
        { name: 'story A', description: 'desc A' },
        { name: 'story B', description: '' },
      ],
    };
    expect(deserializeStoryOptions(raw)).toEqual([
      { name: 'story A', description: 'desc A' },
      { name: 'story B', description: '' },
    ]);
  });
});

describe('ProjectIssuesCacheRepository JSON date restoration', () => {
  type CachedDateKey =
    | 'nextActionDate'
    | 'completionDate50PercentConfidence'
    | 'createdAt'
    | 'updatedAt'
    | 'lastCommentUpdatedAt'
    | 'statusEnteredAt';
  const isoDate = '2027-01-22T00:00:00.000Z';
  const buildJsonRoundTripCache = (): ProjectIssuesCacheDependencies => {
    const storedValues = new Map<string, string>();
    return withInMemoryPendingPatches({
      getSingle: async (key) => {
        const storedValue = storedValues.get(key);
        if (storedValue === undefined) return null;
        const parsed: unknown = JSON.parse(storedValue);
        return parsed;
      },
      setSingle: async (key, value) => {
        storedValues.set(key, JSON.stringify(value));
      },
      withLock: async (_key, fn) => fn(),
    });
  };

  it.each<{
    name: string;
    key: CachedDateKey;
    storedValue: string | null;
    expected: Date | null;
  }>([
    {
      name: 'restores nextActionDate',
      key: 'nextActionDate',
      storedValue: isoDate,
      expected: new Date(isoDate),
    },
    {
      name: 'restores completionDate50PercentConfidence',
      key: 'completionDate50PercentConfidence',
      storedValue: isoDate,
      expected: new Date(isoDate),
    },
    {
      name: 'restores createdAt',
      key: 'createdAt',
      storedValue: isoDate,
      expected: new Date(isoDate),
    },
    {
      name: 'restores updatedAt',
      key: 'updatedAt',
      storedValue: isoDate,
      expected: new Date(isoDate),
    },
    {
      name: 'restores lastCommentUpdatedAt',
      key: 'lastCommentUpdatedAt',
      storedValue: isoDate,
      expected: new Date(isoDate),
    },
    {
      name: 'restores statusEnteredAt',
      key: 'statusEnteredAt',
      storedValue: isoDate,
      expected: new Date(isoDate),
    },
    {
      name: 'keeps a null date as null',
      key: 'nextActionDate',
      storedValue: null,
      expected: null,
    },
    {
      name: 'turns an unparseable date string into null',
      key: 'nextActionDate',
      storedValue: 'not a date',
      expected: null,
    },
  ])(
    '$name when read follows a JSON round trip',
    async ({ key, storedValue, expected }) => {
      const cache = buildJsonRoundTripCache();
      const baseIssue = {
        nameWithOwner: 'owner/repo',
        number: 1,
        title: 'Cached issue',
        url: 'https://github.com/owner/repo/issues/1',
        itemId: 'item-1',
        nextActionDate: null,
        status: 'Todo',
        labels: [],
      };
      await cache.setSingle(`allIssues-${projectId}`, {
        lastFetchedAt: '2027-01-01T00:00:00.000Z',
        lastFullFetchAt: '2027-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [{ ...baseIssue, [key]: storedValue }],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: { 'item-1': '2027-01-01T00:00:00.000Z' },
      });

      const result = await new ProjectIssuesCacheRepository(cache).read(
        projectId,
      );

      expect(result?.issues[0][key]).toEqual(expected);
      expect(result?.issues[0].title).toBe('Cached issue');
      expect(result?.issues[0].status).toBe('Todo');
      expect(result?.itemUpdatedAtByItemId['item-1']).toBe(
        '2027-01-01T00:00:00.000Z',
      );
    },
  );
});

describe('ProjectIssuesCacheRepository concurrent writes on the same on-disk cache file', () => {
  const buildIssueEntry = (itemId: string, url: string): Issue => ({
    nameWithOwner: 'o/r',
    url,
    title: 'title',
    number: 1,
    state: 'OPEN',
    labels: [],
    assignees: [],
    nextActionDate: null,
    nextActionHour: null,
    estimationMinutes: null,
    dependedIssueUrls: [],
    completionDate50PercentConfidence: null,
    status: null,
    story: null,
    org: 'o',
    repo: 'r',
    body: '',
    itemId,
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    author: '',
    closingIssueReferenceUrls: [],
    plainCrossRepoIssueReferenceUrls: [],
    agent: null,
    isRepoArchived: false,
    stateReason: null,
  });

  it('two concurrent removeIssueByItemId calls for the same project but different itemIds both take effect', async () => {
    const cache = buildRacyCacheWithRealLock();
    const repo = new ProjectIssuesCacheRepository(cache);
    const issueA = buildIssueEntry(
      'PVTI_race_a',
      'https://github.com/o/r/issues/101',
    );
    const issueB = buildIssueEntry(
      'PVTI_race_b',
      'https://github.com/o/r/issues/102',
    );
    const issueKeep = buildIssueEntry(
      'PVTI_race_keep',
      'https://github.com/o/r/issues/103',
    );
    await repo.withLock(projectId, async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [issueA, issueB, issueKeep],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      });
    });

    await Promise.all([
      repo.removeIssueByItemId(projectId, 'PVTI_race_a'),
      repo.removeIssueByItemId(projectId, 'PVTI_race_b'),
    ]);

    const result = await repo.read(projectId);
    const remainingItemIds = (result?.issues ?? []).map((i) => i.itemId);
    expect(remainingItemIds).toEqual(['PVTI_race_keep']);
  });

  it('two concurrent updateFieldOptions calls for the same project but different fieldIds both take effect', async () => {
    const cache = buildRacyCacheWithRealLock();
    const repo = new ProjectIssuesCacheRepository(cache);
    await repo.withLock(projectId, async (session) => {
      await session.write({
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      });
    });
    const newStoryOptions: FieldOption[] = [
      { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
      { id: 'story2', name: 'Second Story', color: 'GREEN', description: '' },
    ];
    const newStatusOptions: FieldOption[] = [
      { id: 'st1', name: 'Todo', color: 'GRAY', description: '' },
      { id: 'st2', name: 'In Progress', color: 'BLUE', description: '' },
    ];

    await Promise.all([
      repo.updateFieldOptions(projectId, storyFieldId, newStoryOptions),
      repo.updateFieldOptions(projectId, statusFieldId, newStatusOptions),
    ]);

    const result = await repo.read(projectId);
    expect(result?.project.story?.stories).toEqual(newStoryOptions);
    expect(result?.project.status.statuses).toEqual(newStatusOptions);
  });
});

describe('restoreIssueDateFields', () => {
  it('restores statusEnteredAt from a cached ISO string into a Date', () => {
    const restored = restoreIssueDateFields({
      statusEnteredAt: '2026-12-05T18:00:00.000Z',
    });
    expect(restored.statusEnteredAt).toEqual(new Date('2026-12-05T18:00:00Z'));
  });

  it('restores statusEnteredAt as null when the cached value is invalid', () => {
    expect(restoreIssueDateFields({}).statusEnteredAt).toBeUndefined();
    expect(
      restoreIssueDateFields({ statusEnteredAt: 'not-a-date' }).statusEnteredAt,
    ).toBeNull();
  });

  it('restores every date field from a cached Date instance the same as from its ISO string', () => {
    const iso = '2026-12-05T18:00:00.000Z';
    const dateFields = [
      'nextActionDate',
      'completionDate50PercentConfidence',
      'createdAt',
      'updatedAt',
      'lastCommentUpdatedAt',
      'statusEnteredAt',
    ] as const;
    for (const field of dateFields) {
      expect({
        field,
        value: restoreIssueDateFields({ [field]: new Date(iso) })[field],
      }).toEqual({
        field,
        value: restoreIssueDateFields({ [field]: iso })[field],
      });
    }
  });

  it('restores an invalid cached Date instance as null', () => {
    expect(
      restoreIssueDateFields({ statusEnteredAt: new Date('not-a-date') })
        .statusEnteredAt,
    ).toBeNull();
  });

  describe('ProjectIssuesCacheRepository.replaceIssue', () => {
    it('merges an existing issue, appends a new issue, and serializes Date fields', async () => {
      const stored: Record<string, unknown> = {
        lastFetchedAt: '2026-01-01T00:00:00.000Z',
        lastFullFetchAt: '2026-01-01T00:00:00.000Z',
        project: cachedProject,
        issues: [
          {
            itemId: 'item-1',
            url: 'https://github.com/example/repo/issues/1',
            title: 'old',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        storyIssueUrlByOptionName: {},
        storyOptions: [],
        itemUpdatedAtByItemId: {},
      };
      const dependencies = withInMemoryPendingPatches({
        getSingle: async () => stored,
        setSingle: async (_key, value) => {
          if (typeof value === 'object') Object.assign(stored, value);
        },
        withLock: async (_key, fn) => fn(),
      });
      const appendPendingPatch = jest.spyOn(dependencies, 'appendPendingPatch');
      const repository = new ProjectIssuesCacheRepository(dependencies);
      const buildIssue = (itemId: string, title: string): Issue => ({
        nameWithOwner: 'example/repo',
        number: Number(itemId.slice(-1)),
        title,
        state: 'OPEN',
        status: 'Todo',
        story: null,
        nextActionDate: null,
        nextActionHour: null,
        estimationMinutes: null,
        dependedIssueUrls: [],
        completionDate50PercentConfidence: null,
        url: `https://github.com/example/repo/issues/${itemId.slice(-1)}`,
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
        author: 'author',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
        agent: null,
        stateReason: null,
      });
      await repository.replaceIssue(projectId, buildIssue('item-1', 'new'));
      await repository.replaceIssue(projectId, buildIssue('item-2', 'added'));
      expect(stored.issues).toEqual([
        expect.objectContaining({ itemId: 'item-1', title: 'new' }),
        expect.objectContaining({ itemId: 'item-2', title: 'added' }),
      ]);
      expect(appendPendingPatch.mock.calls[0]?.[1]).toHaveProperty(
        'issue.createdAt',
        '2026-02-01T00:00:00.000Z',
      );
    });
  });
});
