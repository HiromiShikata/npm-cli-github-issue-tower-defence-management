import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CachedProjectIssues,
  ProjectIssuesCacheRepository,
  restoreIssueDateFields,
} from './ProjectIssuesCacheRepository';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import { Issue } from '../../domain/entities/Issue';
import { Project } from '../../domain/entities/Project';
import { withInMemoryPendingPatches } from './projectIssuesCacheTestHelper';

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

const writtenDates = {
  nextActionDate: new Date('2026-02-06T00:00:00.000Z'),
  completionDate50PercentConfidence: new Date('2026-02-02T00:00:00.000Z'),
  createdAt: new Date('2026-02-01T00:00:00.000Z'),
  updatedAt: new Date('2026-02-03T00:00:00.000Z'),
  lastCommentUpdatedAt: new Date('2026-02-04T00:00:00.000Z'),
  statusEnteredAt: new Date('2026-02-05T00:00:00.000Z'),
};

const buildIssue = (): Issue => ({
  nameWithOwner: 'example/repo',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status: 'Todo',
  story: null,
  ...writtenDates,
  nextActionHour: 9,
  estimationMinutes: null,
  dependedIssueUrls: [],
  url: 'https://github.com/example/repo/issues/1',
  assignees: [],
  labels: [],
  org: 'example',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const cached: CachedProjectIssues = {
  lastFetchedAt: '2026-02-01T00:00:00.000Z',
  lastFullFetchAt: '2026-02-01T00:00:00.000Z',
  project,
  issues: [buildIssue()],
  storyIssueUrlByOptionName: {},
  storyOptions: [],
  itemUpdatedAtByItemId: { 'item-1': '2026-02-01T00:00:00.000Z' },
};

describe('ProjectIssuesCacheRepository full-board reads', () => {
  it.each([
    {
      name: 'read',
      read: (repository: ProjectIssuesCacheRepository) =>
        repository.read(projectId),
    },
    {
      name: 'readRaw',
      read: (repository: ProjectIssuesCacheRepository) =>
        repository.readRaw(projectId),
    },
    {
      name: 'readProject',
      read: (repository: ProjectIssuesCacheRepository) =>
        repository.readProject(projectId),
    },
  ])(
    'returns the same value as a fresh repository for $name',
    async ({ read }) => {
      const cacheHome = fs.mkdtempSync(
        path.join(os.tmpdir(), 'full-board-memory-copy-'),
      );
      try {
        const storage = new LocalStorageRepository();
        const cache = new LocalStorageCacheRepository(storage, cacheHome);
        const repository = new ProjectIssuesCacheRepository(
          withInMemoryPendingPatches(cache),
        );
        await repository.writeFullBoard(
          projectId,
          cached,
          new Set(),
          new Set(),
        );

        const fresh = new ProjectIssuesCacheRepository(
          new LocalStorageCacheRepository(
            new LocalStorageRepository(),
            cacheHome,
          ),
        );
        expect(await read(repository)).toEqual(await read(fresh));
      } finally {
        fs.rmSync(cacheHome, { recursive: true, force: true });
      }
    },
  );

  it('returns each issue updatedAt as the written Date', async () => {
    const cacheHome = fs.mkdtempSync(
      path.join(os.tmpdir(), 'full-board-updated-at-'),
    );
    try {
      const cache = new LocalStorageCacheRepository(
        new LocalStorageRepository(),
        cacheHome,
      );
      const repository = new ProjectIssuesCacheRepository(
        withInMemoryPendingPatches(cache),
      );
      await repository.writeFullBoard(projectId, cached, new Set(), new Set());

      const { raw } = await repository.withoutLock(projectId, (session) =>
        session.readRawWithStoredItemIds(),
      );
      expect(raw).not.toBeNull();
      if (raw === null || !('issues' in raw) || !Array.isArray(raw.issues)) {
        throw new Error('cached raw has no issues array');
      }
      const issues: unknown[] = raw.issues;
      expect(issues).toHaveLength(cached.issues.length);
      for (const issue of issues) {
        if (typeof issue !== 'object' || issue === null) {
          throw new Error('cached issue is not an object');
        }
        const restored = restoreIssueDateFields(issue);
        expect(restored.updatedAt).toBeInstanceOf(Date);
        expect(restored.updatedAt).toEqual(writtenDates.updatedAt);
      }
    } finally {
      fs.rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  it('reads the cache file on the first read and reuses it on the second consecutive read', async () => {
    const cacheHome = fs.mkdtempSync(
      path.join(os.tmpdir(), 'full-board-file-read-'),
    );
    try {
      const storage = new LocalStorageRepository();
      const cache = new LocalStorageCacheRepository(storage, cacheHome);
      const getSingle = jest.spyOn(cache, 'getSingle');
      const repository = new ProjectIssuesCacheRepository(
        withInMemoryPendingPatches(cache),
      );
      await repository.writeFullBoard(projectId, cached, new Set(), new Set());
      getSingle.mockClear();

      await repository.read(projectId);
      expect(getSingle).toHaveBeenCalledTimes(1);
      getSingle.mockClear();
      await repository.read(projectId);
      expect(getSingle).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(cacheHome, { recursive: true, force: true });
    }
  });
});
