import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Issue } from '../../domain/entities/Issue';
import { LocalStorageRepository } from './LocalStorageRepository';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import {
  CachedProjectIssues,
  foldCachedWithPendingChanges,
  PendingPatchEntry,
  ProjectIssuesCacheRepository,
  readProjectCacheWithPendingPatches,
} from './ProjectIssuesCacheRepository';
import { withInMemoryPendingPatches } from './projectIssuesCacheTestHelper';

const projectId = 'project';
const key = `allIssues-${projectId}`;
const issueCount = 1_400;

const issueFixture = (index: number): Issue => ({
  itemId: `item-${index}`,
  nameWithOwner: 'example/repo',
  number: index + 1,
  title: `Issue ${index + 1}`,
  url: `https://github.com/example/repo/issues/${index + 1}`,
  state: 'OPEN',
  status: 'Todo by human',
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  assignees: [],
  labels: [],
  org: 'example',
  repo: 'repo',
  body: 'Issue details.',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  author: 'example',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const cacheFixture = (count: number): CachedProjectIssues => ({
  lastFetchedAt: '2026-01-01T00:00:00.000Z',
  lastFullFetchAt: '2026-01-01T00:00:00.000Z',
  project: {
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
  },
  issues: Array.from({ length: count }, (_, index) => issueFixture(index)),
  storyIssueUrlByOptionName: {},
  storyOptions: [],
  itemUpdatedAtByItemId: {},
});

const entry = (fileName: string, payload: unknown): PendingPatchEntry => ({
  fileName,
  payload,
});

const isCachedProjectIssues = (
  value: unknown,
): value is CachedProjectIssues =>
  typeof value === 'object' &&
  value !== null &&
  'issues' in value &&
  Array.isArray(value.issues);

const readCachedProjectIssues = (
  cacheDirectoryPath: string,
  readBody: () => unknown,
): CachedProjectIssues => {
  const result = readProjectCacheWithPendingPatches(
    cacheDirectoryPath,
    readBody,
  );
  if (!isCachedProjectIssues(result))
    throw new Error('cache read returned no issues');
  return result;
};

const itemIdsOf = (cached: { issues: readonly Issue[] }): string[] =>
  cached.issues.map((issue) => issue.itemId);

describe('folding pending changes into the cached issue list', () => {
  describe('result per change kind', () => {
    const cases: {
      name: string;
      pending: PendingPatchEntry[];
      expectedItemIds: string[];
      expectedStatusByItemId: Record<string, string>;
      expectedTitleByItemId: Record<string, string>;
    }[] = [
      {
        name: 'an issueFields patch changes only the named issue status',
        pending: [
          entry('0000000001.json', {
            kind: 'issueFields',
            itemId: 'item-1',
            patch: { status: 'Done' },
          }),
        ],
        expectedItemIds: ['item-0', 'item-1', 'item-2'],
        expectedStatusByItemId: {
          'item-0': 'Todo by human',
          'item-1': 'Done',
          'item-2': 'Todo by human',
        },
        expectedTitleByItemId: {
          'item-0': 'Issue 1',
          'item-1': 'Issue 2',
          'item-2': 'Issue 3',
        },
      },
      {
        name: 'a removeIssue change drops only the named issue',
        pending: [
          entry('0000000001.json', { kind: 'removeIssue', itemId: 'item-1' }),
        ],
        expectedItemIds: ['item-0', 'item-2'],
        expectedStatusByItemId: {
          'item-0': 'Todo by human',
          'item-2': 'Todo by human',
        },
        expectedTitleByItemId: { 'item-0': 'Issue 1', 'item-2': 'Issue 3' },
      },
      {
        name: 'a replaceIssue change replaces the named issue in place',
        pending: [
          entry('0000000001.json', {
            kind: 'replaceIssue',
            itemId: 'item-1',
            issue: { ...issueFixture(1), title: 'Replaced', status: 'Done' },
          }),
        ],
        expectedItemIds: ['item-0', 'item-1', 'item-2'],
        expectedStatusByItemId: {
          'item-0': 'Todo by human',
          'item-1': 'Done',
          'item-2': 'Todo by human',
        },
        expectedTitleByItemId: {
          'item-0': 'Issue 1',
          'item-1': 'Replaced',
          'item-2': 'Issue 3',
        },
      },
      {
        name: 'a replaceIssue change for an unknown item appends it',
        pending: [
          entry('0000000001.json', {
            kind: 'replaceIssue',
            itemId: 'item-new',
            issue: { ...issueFixture(7), itemId: 'item-new', title: 'New' },
          }),
        ],
        expectedItemIds: ['item-0', 'item-1', 'item-2', 'item-new'],
        expectedStatusByItemId: {
          'item-0': 'Todo by human',
          'item-1': 'Todo by human',
          'item-2': 'Todo by human',
          'item-new': 'Todo by human',
        },
        expectedTitleByItemId: {
          'item-0': 'Issue 1',
          'item-1': 'Issue 2',
          'item-2': 'Issue 3',
          'item-new': 'New',
        },
      },
      {
        name: 'changes applied in order: the later one wins on the same issue',
        pending: [
          entry('0000000001.json', {
            kind: 'issueFields',
            itemId: 'item-0',
            patch: { status: 'Done' },
          }),
          entry('0000000002.json', {
            kind: 'issueFields',
            itemId: 'item-0',
            patch: { status: 'In progress' },
          }),
        ],
        expectedItemIds: ['item-0', 'item-1', 'item-2'],
        expectedStatusByItemId: {
          'item-0': 'In progress',
          'item-1': 'Todo by human',
          'item-2': 'Todo by human',
        },
        expectedTitleByItemId: {
          'item-0': 'Issue 1',
          'item-1': 'Issue 2',
          'item-2': 'Issue 3',
        },
      },
    ];

    it.each(cases)(
      'gives the expected list for $name',
      ({
        pending,
        expectedItemIds,
        expectedStatusByItemId,
        expectedTitleByItemId,
      }) => {
        const result = foldCachedWithPendingChanges(cacheFixture(3), pending);

        expect(itemIdsOf(result)).toEqual(expectedItemIds);
        for (const issue of result.issues) {
          expect(issue.status).toBe(expectedStatusByItemId[issue.itemId]);
          expect(issue.title).toBe(expectedTitleByItemId[issue.itemId]);
        }
      },
    );

    it('applies a syncFetched change: updates the fetched issue and the fetch time', () => {
      const result = foldCachedWithPendingChanges(cacheFixture(3), [
        entry('0000000001.json', {
          kind: 'syncFetched',
          issues: [{ ...issueFixture(0), title: 'Synced' }],
          project: null,
          lastFetchedAt: '2026-01-02T00:00:00.000Z',
          itemUpdatedAtByItemId: {},
        }),
      ]);

      expect(itemIdsOf(result)).toEqual(['item-0', 'item-1', 'item-2']);
      expect(result.issues[0].title).toBe('Synced');
      expect(result.issues[1].title).toBe('Issue 2');
    });
  });

  describe('changes to a large cached list', () => {
    let cachePath: string;

    beforeEach(() => {
      cachePath = fs.mkdtempSync(path.join(os.tmpdir(), 'changed-only-fold-'));
    });

    afterEach(() => {
      jest.restoreAllMocks();
      fs.rmSync(cachePath, { recursive: true, force: true });
    });

    const storeWithPendingChange = async (
      body: CachedProjectIssues,
      payload: unknown,
    ): Promise<{ cacheDirectoryPath: string }> => {
      const storage = new LocalStorageCacheRepository(
        new LocalStorageRepository(),
        cachePath,
      );
      await storage.setSingle(key, body);
      await storage.appendPendingPatch(key, payload);
      return { cacheDirectoryPath: path.join(cachePath, key) };
    };

    it('does not structuredClone the whole issue list for one changed issue', async () => {
      const body = cacheFixture(issueCount);
      const { cacheDirectoryPath } = await storeWithPendingChange(body, {
        kind: 'issueFields',
        itemId: 'item-0',
        patch: { status: 'Done' },
      });
      const clone = jest.spyOn(globalThis, 'structuredClone');

      const result = readCachedProjectIssues(cacheDirectoryPath, () => body);

      expect(clone).not.toHaveBeenCalled();
      expect(result.issues).toHaveLength(issueCount);
      expect(result.issues[0].status).toBe('Done');
    });

    it('keeps the input issue list as it was before the fold', async () => {
      const body = cacheFixture(issueCount);
      const snapshot = structuredClone(body);
      const { cacheDirectoryPath } = await storeWithPendingChange(body, {
        kind: 'issueFields',
        itemId: 'item-5',
        patch: { status: 'Done' },
      });

      readCachedProjectIssues(cacheDirectoryPath, () => body);

      expect(body).toEqual(snapshot);
    });

    it('shares the unchanged issue objects with the input list', async () => {
      const body = cacheFixture(issueCount);
      const { cacheDirectoryPath } = await storeWithPendingChange(body, {
        kind: 'issueFields',
        itemId: 'item-5',
        patch: { status: 'Done' },
      });

      const result = readCachedProjectIssues(cacheDirectoryPath, () => body);

      const changedIndex = 5;
      expect(result.issues[changedIndex].status).toBe('Done');
      for (let index = 0; index < issueCount; index += 1) {
        if (index === changedIndex) continue;
        expect(result.issues[index]).toBe(body.issues[index]);
      }
    });
  });

  describe('writes to the cache file', () => {
    let cachePath: string;

    beforeEach(() => {
      cachePath = fs.mkdtempSync(path.join(os.tmpdir(), 'changed-only-write-'));
    });

    afterEach(() => {
      jest.restoreAllMocks();
      fs.rmSync(cachePath, { recursive: true, force: true });
    });

    const setupRepository = async (body: CachedProjectIssues) => {
      const storage = new LocalStorageCacheRepository(
        new LocalStorageRepository(),
        cachePath,
      );
      await storage.setSingle(key, body);
      const dependencies = {
        ...withInMemoryPendingPatches(storage),
        appendPendingPatch: storage.appendPendingPatch,
        listPendingPatches: storage.listPendingPatches,
        removePendingPatches: storage.removePendingPatches,
      };
      return {
        storage,
        repository: new ProjectIssuesCacheRepository(dependencies),
      };
    };

    it('reads the cache file once, not again, for a change right after this process wrote it', async () => {
      const { storage, repository } = await setupRepository(
        cacheFixture(issueCount),
      );
      await repository.patchIssueFields(projectId, 'item-0', {
        status: 'Done',
      });
      const getSingle = jest.spyOn(storage, 'getSingle');

      await repository.patchIssueFields(projectId, 'item-1', {
        status: 'Done',
      });

      expect(getSingle).not.toHaveBeenCalled();
    });

    it('stores the change and keeps the other issues when a write is followed by a read', async () => {
      const { storage, repository } = await setupRepository(
        cacheFixture(3),
      );
      await repository.patchIssueFields(projectId, 'item-0', {
        status: 'Done',
      });
      await repository.patchIssueFields(projectId, 'item-2', {
        status: 'In progress',
      });

      const stored: unknown = await storage.getSingle(key);
      if (!isCachedProjectIssues(stored)) throw new Error('no stored issues');
      expect(
        stored.issues.map(({ itemId, status }) => [itemId, status]),
      ).toEqual([
        ['item-0', 'Done'],
        ['item-1', 'Todo by human'],
        ['item-2', 'In progress'],
      ]);
      const read = await repository.read(projectId);
      expect(read?.issues.map(({ itemId, status }) => [itemId, status])).toEqual(
        stored.issues.map(({ itemId, status }) => [itemId, status]),
      );
    });

    it('reads the same issues from the remembered write as a fresh read of the file', async () => {
      const { storage, repository } = await setupRepository(
        cacheFixture(3),
      );
      await repository.patchIssueFields(projectId, 'item-1', {
        status: 'Done',
      });
      await repository.patchIssueFields(projectId, 'item-2', {
        status: 'In progress',
      });
      const fromMemory = await repository.read(projectId);

      const fresh = new ProjectIssuesCacheRepository({
        ...withInMemoryPendingPatches(storage),
        appendPendingPatch: storage.appendPendingPatch,
        listPendingPatches: storage.listPendingPatches,
        removePendingPatches: storage.removePendingPatches,
      });
      const fromFile = await fresh.read(projectId);

      expect(fromMemory).toEqual(fromFile);
    });

    it('reads the file again when another writer changed it after this process wrote it', async () => {
      const { storage, repository } = await setupRepository(
        cacheFixture(issueCount),
      );
      await repository.patchIssueFields(projectId, 'item-0', {
        status: 'Done',
      });
      await storage.setSingle(key, cacheFixture(2));

      const read = await repository.read(projectId);

      expect(read?.issues.map(({ itemId }) => itemId)).toEqual([
        'item-0',
        'item-1',
      ]);
    });
  });
});
