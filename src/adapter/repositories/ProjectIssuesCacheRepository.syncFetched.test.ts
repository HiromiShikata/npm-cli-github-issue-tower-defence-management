import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CachedProjectIssues,
  ProjectIssuesCacheRepository,
  readProjectCacheWithPendingPatches,
} from './ProjectIssuesCacheRepository';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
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
  beforeEach(() =>
    jest.useFakeTimers({ now: new Date('2026-12-31T12:00:00Z') }),
  );
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
  it('reuses memory on unchanged reads', async () => {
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

describe('project cache notification and operator durability', () => {
  beforeEach(() =>
    jest.useFakeTimers({ now: new Date('2026-12-31T12:00:00Z') }),
  );
  afterEach(() => {
    jest.clearAllTimers();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('keeps untouched item watermarks in the read view and latest.json after a synced change', async () => {
    const cacheHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-sync-'));
    try {
      const storage = new LocalStorageRepository();
      jest
        .spyOn(storage, 'readProcessStartTime')
        .mockReturnValue('constructed-process');
      const cache = new LocalStorageCacheRepository(storage, cacheHome);
      const key = `allIssues-${projectId}`;
      const seededWatermarks = {
        'item-a': '2026-02-01T00:00:00.000Z',
        'item-b': '2026-02-02T00:00:00.000Z',
      };
      await cache.setSingle(key, {
        ...baseRaw,
        issues: [
          buildIssue('item-a', 'First issue', 'Todo'),
          buildIssue('item-b', 'Untouched issue', 'Todo'),
        ],
        itemUpdatedAtByItemId: seededWatermarks,
      });
      const repository = new ProjectIssuesCacheRepository(cache);

      await repository.recordSyncedChanges(projectId, new Set(), {
        issues: [buildIssue('item-a', 'Synced issue', 'Done')],
        project,
        lastFetchedAt: '2026-12-31T12:00:00.000Z',
        itemUpdatedAtByItemId: { 'item-a': '2026-12-31T11:00:00.000Z' },
      });
      await repository.flushPendingFolds(projectId);

      const readView: CachedProjectIssues | null =
        await repository.read(projectId);
      const parseWatermarks: (text: string) => {
        itemUpdatedAtByItemId: Record<string, string>;
      } = JSON.parse;
      const onDisk = parseWatermarks(
        fs.readFileSync(path.join(cacheHome, key, 'latest.json'), 'utf8'),
      );
      expect({
        readView: readView?.itemUpdatedAtByItemId['item-b'],
        onDisk: onDisk.itemUpdatedAtByItemId['item-b'],
      }).toEqual({
        readView: seededWatermarks['item-b'],
        onDisk: seededWatermarks['item-b'],
      });
    } finally {
      fs.rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  it('keeps previous cache on rename failure', async () => {
    const cacheHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-failure-'));
    try {
      const storage = new LocalStorageRepository();
      const cache = new LocalStorageCacheRepository(storage, cacheHome);
      const key = `allIssues-${projectId}`;
      await cache.setSingle(key, baseRaw);
      const filename = path.join(cacheHome, key, 'latest.json');
      const previous = fs.readFileSync(filename, 'utf8');
      jest.spyOn(storage, 'rename').mockImplementation(() => {
        throw new Error('replacement refused');
      });

      await expect(
        cache.setSingle(key, {
          ...baseRaw,
          lastFetchedAt: '2026-12-31T12:00:00Z',
          issues: [],
        }),
      ).rejects.toThrow('replacement refused');

      expect(fs.readFileSync(filename, 'utf8')).toBe(previous);
    } finally {
      fs.rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  it.each([
    {
      name: 'Status notification',
      write: (repository: ProjectIssuesCacheRepository) =>
        repository.patchIssueFields(
          projectId,
          'item-1',
          { status: 'Blocked' },
          'deferred',
        ),
      expected: { status: 'Blocked' },
      kind: 'issueFields',
    },
    {
      name: 'operator write',
      write: (repository: ProjectIssuesCacheRepository) =>
        repository.patchIssueFields(
          projectId,
          'item-1',
          { story: 'Operator story' },
          'deferred',
        ),
      expected: { story: 'Operator story' },
      kind: 'issueFields',
    },
    {
      name: 'watched issue update',
      write: (repository: ProjectIssuesCacheRepository) =>
        repository.replaceIssue(
          projectId,
          buildIssue('item-1', 'Watched title', 'Done'),
          'deferred',
        ),
      expected: { title: 'Watched title', status: 'Done' },
      kind: 'replaceIssue',
    },
  ])('appends and recovers $name', async ({ write, expected, kind }) => {
    const cacheHome = fs.mkdtempSync(
      path.join(os.tmpdir(), 'cache-notification-'),
    );
    try {
      const storage = new LocalStorageRepository();
      jest
        .spyOn(storage, 'readProcessStartTime')
        .mockReturnValue('constructed-process');
      const cache = new LocalStorageCacheRepository(storage, cacheHome);
      const key = `allIssues-${projectId}`;
      await cache.setSingle(key, baseRaw);
      const filename = path.join(cacheHome, key, 'latest.json');
      const previous = fs.readFileSync(filename, 'utf8');
      const repository = new ProjectIssuesCacheRepository(cache);
      const fullWrite = jest.spyOn(cache, 'setSingle');

      await write(repository);

      expect(fullWrite).not.toHaveBeenCalled();
      expect(fs.readFileSync(filename, 'utf8')).toBe(previous);
      const pending = await cache.listPendingPatches(key);
      expect(pending).toHaveLength(1);
      expect(pending?.[0].payload).toMatchObject({ kind });
      const restarted = new ProjectIssuesCacheRepository(
        new LocalStorageCacheRepository(
          new LocalStorageRepository(),
          cacheHome,
        ),
      );
      expect(await restarted.read(projectId)).toMatchObject({
        issues: [expect.objectContaining(expected)],
      });
    } finally {
      fs.rmSync(cacheHome, { recursive: true, force: true });
    }
  });
});
