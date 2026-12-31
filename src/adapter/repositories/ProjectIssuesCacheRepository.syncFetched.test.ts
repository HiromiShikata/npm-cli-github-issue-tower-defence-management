import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ProjectIssuesCacheRepository,
  readProjectCacheWithPendingPatches,
} from './ProjectIssuesCacheRepository';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import { createInMemoryPendingPatchStore } from './projectIssuesCacheTestHelper';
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

const buildIssue = (itemId: string, title: string, status: string): Issue => ({
  nameWithOwner: 'example/repo',
  number: 1,
  title,
  state: 'OPEN',
  status,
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

describe('project cache repeated file reads', () => {
  it('R7: reuses the in-memory cache on consecutive reads of an unchanged file', async () => {
    const cacheHome = fs.mkdtempSync(path.join(os.tmpdir(), 'fold-read-'));
    const storage = new LocalStorageRepository();
    const cache = new LocalStorageCacheRepository(storage, cacheHome);
    const key = `allIssues-${projectId}`;
    const directory = path.join(cacheHome, key);
    try {
      await cache.setSingle(key, baseRaw);
      const fileRead = jest.spyOn(storage, 'read');
      const read = () =>
        readProjectCacheWithPendingPatches(directory, () => {
          const content = storage.read(path.join(directory, 'latest.json'));
          return content === null ? null : JSON.parse(content);
        });

      expect(read()).toMatchObject({ issues: [{ title: 'before' }] });
      expect(fileRead).toHaveBeenCalledTimes(1);
      fileRead.mockClear();
      expect(read()).toMatchObject({ issues: [{ title: 'before' }] });
      expect(fileRead).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(cacheHome, { recursive: true, force: true });
    }
  });
});

const baseRaw = {
  lastFetchedAt: '2026-02-01T00:00:00.000Z',
  lastFullFetchAt: '2026-02-01T00:00:00.000Z',
  project,
  issues: [
    {
      ...buildIssue('item-1', 'before', 'Todo'),
      updatedAt: '2026-02-03T00:00:00.000Z',
    },
  ],
  storyIssueUrlByOptionName: {},
  storyOptions: [],
  itemUpdatedAtByItemId: { 'item-1': '2026-02-01T00:00:00.000Z' },
};

const buildRepository = (options?: {
  appendFailure?: Error;
  beforeSyncAppend?: () => Promise<void>;
}) => {
  const store = createInMemoryPendingPatchStore();
  let base: unknown = baseRaw;
  const setSingle = jest.fn(async (_key: string, value: unknown) => {
    base = value;
  });
  let syncAppended = false;
  const deps = {
    getSingle: async () => base,
    getSingleFingerprint: async () => null,
    setSingle,
    withLock: async <T>(_key: string, fn: () => Promise<T>): Promise<T> => fn(),
    listPendingPatches: store.listPendingPatches,
    removePendingPatches: store.removePendingPatches,
    appendPendingPatch: async (key: string, payload: unknown) => {
      if (options?.appendFailure !== undefined) throw options.appendFailure;
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'kind' in payload &&
        payload.kind === 'syncFetched' &&
        !syncAppended
      ) {
        syncAppended = true;
        await options?.beforeSyncAppend?.();
      }
      return store.appendPendingPatch(key, payload);
    },
  };
  const repository = new ProjectIssuesCacheRepository(deps, {
    runFold: async () => ({ status: 'lock-busy' }),
  });
  return { repository, setSingle, store };
};

const kindOf = (payload: unknown): unknown =>
  typeof payload === 'object' && payload !== null && 'kind' in payload
    ? payload.kind
    : undefined;

const buildRepositoryOrThrow = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('repository was not built');
  return value;
};

const syncedChange = {
  issues: [buildIssue('item-1', 'after', 'Done')],
  project: null,
  lastFetchedAt: '2026-02-02T00:00:00.000Z',
  itemUpdatedAtByItemId: { 'item-1': '2026-02-02T00:00:00.000Z' },
};

describe('ProjectIssuesCacheRepository.recordSyncedChanges', () => {
  it('records one sync patch and writes no full cache on the calling thread', async () => {
    const { repository, setSingle, store } = buildRepository();

    await repository.recordSyncedChanges(projectId, new Set(), syncedChange);

    expect(setSingle).not.toHaveBeenCalled();
    const pending = await store.listPendingPatches('allIssues-PVT_project123');
    expect(pending?.map(({ payload }) => kindOf(payload))).toEqual([
      'syncFetched',
    ]);
  });

  it('folds the recorded sync into the cache when it is read', async () => {
    const { repository } = buildRepository();

    await repository.recordSyncedChanges(projectId, new Set(), syncedChange);
    const raw = await repository.readRaw(projectId);

    expect(raw).toMatchObject({
      lastFetchedAt: '2026-02-02T00:00:00.000Z',
      issues: [
        expect.objectContaining({
          itemId: 'item-1',
          title: 'after',
          status: 'Done',
        }),
      ],
      itemUpdatedAtByItemId: { 'item-1': '2026-02-02T00:00:00.000Z' },
    });
  });

  it('keeps a change recorded between the sync read and its append', async () => {
    const racing = {
      kind: 'issueFields',
      itemId: 'item-1',
      patch: { status: 'Blocked' },
    };
    const repositoryForRace: { current?: ReturnType<typeof buildRepository> } =
      {};
    repositoryForRace.current = buildRepository({
      beforeSyncAppend: async () => {
        await repositoryForRace.current?.store.appendPendingPatch(
          'allIssues-PVT_project123',
          racing,
        );
      },
    });
    const { repository, store } = buildRepositoryOrThrow(
      repositoryForRace.current,
    );

    await repository.recordSyncedChanges(projectId, new Set(), syncedChange);
    const raw = await repository.readRaw(projectId);
    const pending = await store.listPendingPatches('allIssues-PVT_project123');

    expect(pending?.map(({ payload }) => kindOf(payload))).toEqual([
      'syncFetched',
      'issueFields',
    ]);
    expect(raw).toMatchObject({
      issues: [
        expect.objectContaining({ itemId: 'item-1', status: 'Blocked' }),
      ],
    });
  });

  it('propagates a failed append and leaves the cache and pending patches unchanged', async () => {
    const { repository, setSingle, store } = buildRepository({
      appendFailure: new Error('disk full'),
    });

    await expect(
      repository.recordSyncedChanges(projectId, new Set(), syncedChange),
    ).rejects.toThrow('disk full');

    expect(setSingle).not.toHaveBeenCalled();
    expect(await store.listPendingPatches('allIssues-PVT_project123')).toEqual(
      [],
    );
  });
});
