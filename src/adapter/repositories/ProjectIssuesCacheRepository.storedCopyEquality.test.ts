import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Issue } from '../../domain/entities/Issue';
import { Project } from '../../domain/entities/Project';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import {
  CachedProjectIssues,
  ProjectIssuesCacheRepository,
} from './ProjectIssuesCacheRepository';

const projectId = 'PVT_stored_copy_equality';
const cacheFileName = path.join('allIssues-' + projectId, 'latest.json');

const project: Project = {
  id: projectId,
  url: 'https://github.com/users/example/projects/1',
  databaseId: 1,
  name: 'Stored copy equality board',
  status: { name: 'Status', fieldId: 'status', statuses: [] },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'Story',
    fieldId: 'story',
    databaseId: 2,
    stories: [
      {
        id: 'story-option',
        name: 'Story option',
        color: 'BLUE',
        description: 'desc',
      },
    ],
    workflowManagementStory: { id: 'workflow-story', name: 'Workflow story' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const buildIssue = (itemId: string, omitOptionalDates: boolean): Issue => ({
  nameWithOwner: 'example/repo',
  number: 1,
  title: 'Stored issue',
  state: 'OPEN',
  status: 'Todo',
  story: null,
  nextActionDate: new Date('x'),
  nextActionHour: 9,
  estimationMinutes: 30,
  dependedIssueUrls: ['https://github.com/example/repo/issues/2'],
  completionDate50PercentConfidence: new Date('2027-01-02T00:00:00.000Z'),
  url: `https://github.com/example/repo/issues/${itemId}`,
  assignees: [],
  labels: ['story'],
  org: 'example',
  repo: 'repo',
  body: 'body',
  itemId,
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2027-01-01T00:00:00.000Z'),
  ...(omitOptionalDates
    ? {}
    : {
        updatedAt: undefined,
        lastCommentUpdatedAt: undefined,
        statusEnteredAt: undefined,
      }),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const cached = (issueCount = 2): CachedProjectIssues => ({
  lastFetchedAt: '2027-01-01T01:00:00.000Z',
  lastFullFetchAt: '2027-01-01T01:00:00.000Z',
  project,
  issues: Array.from({ length: issueCount }, (_, index) =>
    buildIssue(`item-${index + 1}`, index === 1),
  ),
  storyIssueUrlByOptionName: { 'Story option': 'https://example.test/story/1' },
  storyOptions: [{ name: 'Story option', description: 'desc' }],
  itemUpdatedAtByItemId: { 'item-1': '2027-01-01T00:00:00.000Z' },
});

const buildHarness = () => {
  const cacheHome = fs.mkdtempSync(
    path.join(os.tmpdir(), 'stored-copy-equality-'),
  );
  const storage = new LocalStorageRepository();
  const cache = new LocalStorageCacheRepository(storage, cacheHome);
  const repository = new ProjectIssuesCacheRepository(cache);
  return {
    cache,
    repository,
    filename: path.join(cacheHome, cacheFileName),
    dispose: () => fs.rmSync(cacheHome, { recursive: true, force: true }),
  };
};

const readFileRaw = (filename: string): object => {
  const value: unknown = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (typeof value !== 'object' || value === null)
    throw new Error('cache file is not an object');
  return value;
};

const expectStoredCopy = async (
  repository: ProjectIssuesCacheRepository,
  filename: string,
): Promise<void> => {
  const stored = await repository.withoutLock(projectId, (session) =>
    session.readRawWithStoredItemIds(),
  );
  expect(stored.raw).toStrictEqual(readFileRaw(filename));
};

describe('ProjectIssuesCacheRepository stored copy equality', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test('keeps the in-memory raw value deeply equal to the file after a full-board write', async () => {
    const harness = buildHarness();
    try {
      const value = cached();
      await harness.repository.writeFullBoard(
        projectId,
        value,
        new Set(),
        new Set(),
      );

      await expectStoredCopy(harness.repository, harness.filename);
    } finally {
      harness.dispose();
    }
  });

  test('keeps the in-memory raw value deeply equal to the file when a known pending change is taken in', async () => {
    const harness = buildHarness();
    try {
      await harness.cache.setSingle(`allIssues-${projectId}`, cached());
      const pendingFileName = await harness.cache.appendPendingPatch(
        `allIssues-${projectId}`,
        {
          kind: 'syncFetched',
          issues: [],
          project: null,
          lastFetchedAt: null,
          itemUpdatedAtByItemId: {},
        },
      );
      const pendingBeforeFetch = new Set<string>();
      const pendingAtMerge = new Set([pendingFileName]);
      await harness.repository.writeFullBoard(
        projectId,
        cached(),
        pendingBeforeFetch,
        pendingAtMerge,
      );

      const fileRaw = readFileRaw(harness.filename);
      if (!('takenInPendingFileNames' in fileRaw))
        throw new Error('cache file has no takenInPendingFileNames');
      const stored = await harness.repository.withoutLock(
        projectId,
        (session) => session.readRawWithStoredItemIds(),
      );
      expect(stored.raw).toStrictEqual(fileRaw);
      if (stored.raw === null || !('takenInPendingFileNames' in stored.raw))
        throw new Error('stored raw has no takenInPendingFileNames');
      expect(stored.raw.takenInPendingFileNames).toEqual(
        expect.arrayContaining([pendingFileName]),
      );
    } finally {
      harness.dispose();
    }
  });

  test('keeps the in-memory copy equal to a fresh read of the file when a change arrives during the fetch', async () => {
    const harness = buildHarness();
    try {
      await harness.cache.setSingle(`allIssues-${projectId}`, cached());
      const beforeFetch = await harness.repository.withoutLock(
        projectId,
        (session) => session.readRawWithStoredItemIds(),
      );
      const changeFileName = await harness.cache.appendPendingPatch(
        `allIssues-${projectId}`,
        {
          kind: 'issueFields',
          itemId: 'item-1',
          patch: { status: 'Changed during fetch' },
        },
      );
      const atMerge = await harness.repository.withoutLock(
        projectId,
        (session) => session.readRawWithStoredItemIds(),
      );
      expect(beforeFetch.pendingFileNames).not.toContain(changeFileName);
      expect(atMerge.pendingFileNames).toContain(changeFileName);

      await harness.repository.writeFullBoard(
        projectId,
        cached(),
        beforeFetch.pendingFileNames,
        atMerge.pendingFileNames,
      );

      const fileRaw = readFileRaw(harness.filename);
      const inMemory = await harness.repository.withoutLock(
        projectId,
        (session) => session.readRawWithStoredItemIds(),
      );
      const freshRepository = new ProjectIssuesCacheRepository(harness.cache);
      const fresh = await freshRepository.withoutLock(projectId, (session) =>
        session.readRawWithStoredItemIds(),
      );
      expect(inMemory.raw).toStrictEqual(fileRaw);
      expect(fresh.raw).toStrictEqual(fileRaw);
      expect(inMemory.raw).toStrictEqual(fresh.raw);
      expect(inMemory.pendingFileNames).not.toContain(changeFileName);
    } finally {
      harness.dispose();
    }
  });

  test('returns a raw value equal to the file when a read starts during conversion of a large board', async () => {
    const harness = buildHarness();
    try {
      const write = harness.repository.writeFullBoard(
        projectId,
        cached(3000),
        new Set(),
        new Set(),
      );
      const read = harness.repository.withoutLock(projectId, (session) =>
        session.readRawWithStoredItemIds(),
      );
      await write;
      const stored = await read;
      expect(stored.raw).toStrictEqual(readFileRaw(harness.filename));
    } finally {
      harness.dispose();
    }
  });

  test('discards an unknown pending change and returns the file content on the next read', async () => {
    const harness = buildHarness();
    try {
      const value = cached();
      await harness.cache.setSingle(`allIssues-${projectId}`, value);
      await harness.repository.read(projectId);
      await harness.cache.appendPendingPatch(`allIssues-${projectId}`, {
        kind: 'issueFields',
        itemId: 'item-1',
        patch: { status: 'Changed by another process' },
      });
      await harness.repository.writeFullBoard(
        projectId,
        value,
        new Set(),
        new Set(),
      );

      await expectStoredCopy(harness.repository, harness.filename);
    } finally {
      harness.dispose();
    }
  });
});
