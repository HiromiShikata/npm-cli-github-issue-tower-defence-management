import { mock } from 'jest-mock-extended';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Issue } from '../../domain/entities/Issue';
import {
  CachedProjectIssues,
  ProjectIssuesCacheRepository,
} from './ProjectIssuesCacheRepository';
import {
  ProjectCacheLockBusyError,
  LocalStorageCacheRepository,
  Sleep,
} from './LocalStorageCacheRepository';
import { withInMemoryPendingPatches } from './projectIssuesCacheTestHelper';
import { LocalStorageRepository } from './LocalStorageRepository';

const projectId = 'project';
const cacheKey = `allIssues-${projectId}`;

const issue = (itemId: string): Issue => ({
  itemId,
  nameWithOwner: 'example/repo',
  number: Number(itemId.replace('item-', '')),
  title: 'Before',
  url: `https://github.com/example/repo/issues/${itemId}`,
  state: 'OPEN',
  status: 'Todo',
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
  body: '',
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

const initialCache = (): CachedProjectIssues => ({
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
  issues: Array.from({ length: 10 }, (_, index) => issue(`item-${index}`)),
  storyIssueUrlByOptionName: {},
  storyOptions: [],
  itemUpdatedAtByItemId: {},
});

type Fingerprint = {
  inode: number;
  size: number;
  mtimeNs: bigint;
  ctimeNs: bigint;
};

const buildStorage = () => {
  const files = new Map<string, { json: string; fingerprint: Fingerprint }>();
  let inode = 0;
  const setSingle = jest.fn(async (key: string, value: unknown) => {
    const json = JSON.stringify(value);
    inode += 1;
    files.set(key, {
      json,
      fingerprint: {
        inode,
        size: Buffer.byteLength(json),
        mtimeNs: 1n,
        ctimeNs: 1n,
      },
    });
  });
  const getSingle = jest.fn(async (key: string): Promise<unknown> => {
    const file = files.get(key);
    if (file === undefined) return null;
    const parsed: unknown = JSON.parse(file.json);
    return parsed;
  });
  const getSingleFingerprint = jest.fn(
    async (key: string): Promise<Fingerprint | null> =>
      files.get(key)?.fingerprint ?? null,
  );
  const lockTails = new Map<string, Promise<unknown>>();
  const heldLocks = new Set<string>();
  const withLock = mock<LocalStorageCacheRepository>().withLock;
  withLock.mockImplementation(
    <T>(
      key: string,
      fn: () => Promise<T>,
      _sleep?: Sleep,
      _now?: () => number,
      acquireTimeoutMs?: number,
    ) => {
      if (heldLocks.has(key) && acquireTimeoutMs === 0)
        return Promise.reject(new ProjectCacheLockBusyError('busy'));
      const result = (lockTails.get(key) ?? Promise.resolve()).then(
        async () => {
          heldLocks.add(key);
          try {
            return await fn();
          } finally {
            heldLocks.delete(key);
          }
        },
      );
      lockTails.set(
        key,
        result.catch(() => undefined),
      );
      return result;
    },
  );
  const storage = {
    ...withInMemoryPendingPatches({ getSingle, setSingle, withLock }),
    getSingleFingerprint,
  };
  return { storage, getSingle, setSingle, getSingleFingerprint, withLock };
};

type FoldOutcome =
  { status: 'folded'; appliedFileNames: string[] } | { status: 'lock-busy' };

type Repository = Omit<ProjectIssuesCacheRepository, 'patchIssueFields'> & {
  flushPendingFolds?: (projectId?: string) => Promise<void>;
  patchIssueFields(
    ...args: [
      ...Parameters<ProjectIssuesCacheRepository['patchIssueFields']>,
      writeMode?: 'immediate' | 'deferred',
    ]
  ): Promise<void>;
};

const RepositoryConstructor: new (
  dependencies: ConstructorParameters<typeof ProjectIssuesCacheRepository>[0],
  options?: {
    runFold?: (key: string) => Promise<FoldOutcome>;
    retryDelayMs?: number;
  },
) => Repository = ProjectIssuesCacheRepository;

const flushPendingFolds = (repository: Repository): Promise<void> => {
  if (repository.flushPendingFolds === undefined)
    return Promise.reject(new Error('flushPendingFolds export is missing'));
  return repository.flushPendingFolds(projectId);
};

const setup = async () => {
  const fake = buildStorage();
  await fake.storage.setSingle(cacheKey, initialCache());
  fake.setSingle.mockClear();
  const runFold = jest.fn(async (key: string): Promise<FoldOutcome> => {
    const appliedFileNames: string[] = [];
    const folder = new ProjectIssuesCacheRepository(fake.storage);
    await folder.withLock(projectId, async (session) => {
      const pending = (await fake.storage.listPendingPatches(key)) ?? [];
      const raw = await session.readRaw();
      if (raw !== null && pending.length > 0) await session.writeRaw(raw);
      appliedFileNames.push(...pending.map((entry) => entry.fileName));
    });
    return { status: 'folded', appliedFileNames };
  });
  const createRepository = () =>
    new RepositoryConstructor(fake.storage, { runFold, retryDelayMs: 10_000 });
  return { ...fake, runFold, createRepository, repository: createRepository() };
};

const deferChange = async (
  repository: Repository,
  index = 0,
  status = 'Done',
) =>
  repository.patchIssueFields(
    projectId,
    `item-${index}`,
    { status },
    'deferred',
  );

describe('append-only project cache', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([true, false])(
    'preserves unchanged project and metadata references with fingerprint available: %s',
    async (fingerprintAvailable) => {
      const { storage, getSingle, getSingleFingerprint } = buildStorage();
      const cached = initialCache();
      await storage.setSingle(cacheKey, cached);
      getSingle.mockResolvedValue(cached);
      if (!fingerprintAvailable) getSingleFingerprint.mockResolvedValue(null);
      const repository = new RepositoryConstructor(storage);

      for (let readIndex = 0; readIndex < 2; readIndex += 1) {
        const result = await repository.read(projectId);
        expect(result?.project).toBe(cached.project);
        expect(result?.storyIssueUrlByOptionName).toBe(
          cached.storyIssueUrlByOptionName,
        );
        expect(result?.storyOptions).toBe(cached.storyOptions);
        expect(result?.itemUpdatedAtByItemId).toBe(
          cached.itemUpdatedAtByItemId,
        );
      }
    },
  );

  it('isolates pending issue changes from earlier reads and restores the base after pending removal', async () => {
    const { repository, storage, setSingle } = await setup();
    const beforePatch = await repository.read(projectId);
    expect(beforePatch?.issues[0].status).toBe('Todo');

    await deferChange(repository);
    const withPatch = await repository.read(projectId);
    expect(withPatch?.issues[0].status).toBe('Done');
    expect(withPatch?.project).toBe(beforePatch?.project);
    expect(beforePatch?.issues[0].status).toBe('Todo');

    const pending = (await storage.listPendingPatches(cacheKey)) ?? [];
    expect(pending).toHaveLength(1);
    await storage.removePendingPatches(
      cacheKey,
      pending.map(({ fileName }) => fileName),
    );
    const afterRemoval = await repository.read(projectId);
    expect(afterRemoval?.issues[0].status).toBe('Todo');
    expect(beforePatch?.issues[0].status).toBe('Todo');
    expect(withPatch?.issues[0].status).toBe('Done');
    expect(setSingle).not.toHaveBeenCalled();
  });

  it('flushes deferred changes into latest.json and removes pending files before shutdown resolves', async () => {
    const cacheDirectoryPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'append-only-project-cache-'),
    );
    try {
      const storage = new LocalStorageCacheRepository(
        new LocalStorageRepository(),
        cacheDirectoryPath,
      );
      await storage.setSingle(cacheKey, initialCache());
      const repository = new RepositoryConstructor(storage);
      const latestFilePath = path.join(
        cacheDirectoryPath,
        cacheKey,
        'latest.json',
      );
      const pendingDirectoryPath = path.join(
        cacheDirectoryPath,
        `${cacheKey}.pending`,
      );

      await deferChange(repository, 0, 'Done');
      await deferChange(repository, 1, 'In progress');
      expect(fs.readdirSync(pendingDirectoryPath)).toHaveLength(2);
      const beforeFlush: unknown = JSON.parse(
        fs.readFileSync(latestFilePath, 'utf8'),
      );
      expect(beforeFlush).toHaveProperty('issues.0.status', 'Todo');
      expect(beforeFlush).toHaveProperty('issues.1.status', 'Todo');

      if (repository.flushPendingFolds === undefined)
        throw new Error('flushPendingFolds export is missing');
      await repository.flushPendingFolds();

      const afterFlush: unknown = JSON.parse(
        fs.readFileSync(latestFilePath, 'utf8'),
      );
      expect(afterFlush).toHaveProperty('issues.0.status', 'Done');
      expect(afterFlush).toHaveProperty('issues.1.status', 'In progress');
      expect(
        fs.existsSync(pendingDirectoryPath)
          ? fs.readdirSync(pendingDirectoryPath)
          : [],
      ).toEqual([]);
    } finally {
      fs.rmSync(cacheDirectoryPath, { recursive: true, force: true });
    }
  });

  it.each([
    { patch: { status: 'Done' }, field: 'status', expected: 'Done' },
    { patch: { story: 'Story' }, field: 'story', expected: 'Story' },
  ])(
    'writes default $field changes synchronously and removes pending files',
    async ({ patch, field, expected }) => {
      const { repository, storage, setSingle } = await setup();
      await repository.patchIssueFields(projectId, 'item-0', patch);
      expect(setSingle).toHaveBeenCalledTimes(1);
      expect(await storage.getSingle(cacheKey)).toHaveProperty(
        `issues.0.${field}`,
        expected,
      );
      expect((await storage.listPendingPatches(cacheKey)) ?? []).toEqual([]);
    },
  );

  it('defers full writes and retains the appended pending file before resolving', async () => {
    const { repository, storage, setSingle } = await setup();
    await deferChange(repository);
    expect(setSingle).toHaveBeenCalledTimes(0);
    expect(await storage.listPendingPatches(cacheKey)).toHaveLength(1);
  });

  it('folds ten deferred changes with one runner call and one full write', async () => {
    const { repository, runFold, setSingle, storage } = await setup();
    for (let index = 0; index < 10; index += 1)
      await deferChange(repository, index);
    expect(setSingle).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(10_000);
    await flushPendingFolds(repository);
    expect(runFold).toHaveBeenCalledTimes(1);
    expect(runFold).toHaveBeenCalledWith(cacheKey);
    expect(setSingle).toHaveBeenCalledTimes(1);
    const folded = await storage.getSingle(cacheKey);
    for (let index = 0; index < 10; index += 1)
      expect(folded).toHaveProperty(`issues.${index}.status`, 'Done');
  });

  it('waits ten seconds after the last change before folding the batch', async () => {
    const { repository, runFold } = await setup();
    await deferChange(repository);
    await jest.advanceTimersByTimeAsync(5_000);
    await deferChange(repository, 1);
    await jest.advanceTimersByTimeAsync(9_999);
    expect(runFold).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(runFold).toHaveBeenCalledTimes(1);
  });

  it('folds no later than thirty seconds while deferred changes arrive every five seconds', async () => {
    const { repository, runFold, setSingle } = await setup();
    await deferChange(repository);
    for (let index = 1; index < 6; index += 1) {
      await jest.advanceTimersByTimeAsync(5_000);
      await deferChange(repository, index);
    }
    await jest.advanceTimersByTimeAsync(5_000);
    expect(runFold.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(setSingle.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('retains lock-busy patches and retries after ten seconds rather than one hundred milliseconds', async () => {
    const { repository, runFold, storage } = await setup();
    runFold.mockResolvedValueOnce({ status: 'lock-busy' });
    await deferChange(repository);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(runFold).toHaveBeenCalledTimes(1);
    expect(await storage.listPendingPatches(cacheKey)).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(100);
    expect(runFold).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(9_900);
    expect(runFold).toHaveBeenCalledTimes(2);
    expect((await storage.listPendingPatches(cacheKey)) ?? []).toEqual([]);
    expect(await storage.getSingle(cacheKey)).toHaveProperty(
      'issues.0.status',
      'Done',
    );
  });

  it('keeps the ten-second busy retry deadline when another deferred change arrives', async () => {
    const { repository, runFold, storage } = await setup();
    runFold.mockResolvedValueOnce({ status: 'lock-busy' });
    await deferChange(repository);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(runFold).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(5_000);
    await deferChange(repository, 1);
    await jest.advanceTimersByTimeAsync(4_999);
    expect(runFold).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(runFold).toHaveBeenCalledTimes(2);
    expect((await storage.listPendingPatches(cacheKey)) ?? []).toEqual([]);
    const folded = await storage.getSingle(cacheKey);
    expect(folded).toHaveProperty('issues.0.status', 'Done');
    expect(folded).toHaveProperty('issues.1.status', 'Done');
  });

  it('logs runner errors, retries after ten seconds, and rejects flush with the same error without deleting patches', async () => {
    const { repository, runFold, storage } = await setup();
    const error = new Error('fold runner failed');
    const logged = jest.spyOn(console, 'error').mockImplementation();
    runFold.mockRejectedValue(error);
    await deferChange(repository);
    const pending = await storage.listPendingPatches(cacheKey);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(runFold).toHaveBeenCalledTimes(1);
    expect(
      logged.mock.calls.some(
        (args: unknown[]) =>
          args.includes(error) &&
          args.some(
            (value) => typeof value === 'string' && value.includes(projectId),
          ),
      ),
    ).toBe(true);
    await jest.advanceTimersByTimeAsync(100);
    expect(runFold).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(9_900);
    expect(runFold).toHaveBeenCalledTimes(2);
    await expect(flushPendingFolds(repository)).rejects.toBe(error);
    expect(runFold).toHaveBeenCalledTimes(3);
    expect(await storage.listPendingPatches(cacheKey)).toEqual(pending);
    expect(pending).toHaveLength(1);
  });

  it('preserves a later patch excluded from the running fold and applies it exactly once on the next fold', async () => {
    const { repository, runFold, storage, setSingle } = await setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ordinaryFold = runFold.getMockImplementation();
    if (ordinaryFold === undefined) throw new Error('missing test runner');
    runFold.mockImplementationOnce(async (key) => {
      const outcome = await ordinaryFold(key);
      await gate;
      return outcome;
    });
    await deferChange(repository, 0, 'Earlier');
    await jest.advanceTimersByTimeAsync(10_000);
    expect(runFold).toHaveBeenCalledTimes(1);
    try {
      await deferChange(repository, 1, 'Later');
      const later = await storage.listPendingPatches(cacheKey);
      expect(later).toHaveLength(1);
    } finally {
      release();
    }
    await flushPendingFolds(repository);
    await jest.advanceTimersByTimeAsync(10_000);
    await flushPendingFolds(repository);
    expect(runFold).toHaveBeenCalledTimes(2);
    expect(setSingle).toHaveBeenCalledTimes(2);
    expect((await storage.listPendingPatches(cacheKey)) ?? []).toEqual([]);
    expect(await storage.getSingle(cacheKey)).toHaveProperty(
      'issues',
      expect.arrayContaining([
        expect.objectContaining({ itemId: 'item-0', status: 'Earlier' }),
        expect.objectContaining({ itemId: 'item-1', status: 'Later' }),
      ]),
    );
  });

  it('lists deferred patches in their append order', async () => {
    const { repository, storage } = await setup();
    for (const status of ['First', 'Second', 'Third'])
      await deferChange(repository, 0, status);
    const listed = (await storage.listPendingPatches(cacheKey)) ?? [];
    expect(listed.map((entry) => entry.payload)).toEqual(
      ['First', 'Second', 'Third'].map((status) => ({
        kind: 'issueFields',
        itemId: 'item-0',
        patch: { status },
      })),
    );
  });

  it('records a warm deferred change without a full read and with at most one fingerprint check', async () => {
    const { repository, getSingle, getSingleFingerprint } = await setup();
    await deferChange(repository, 0, 'In progress');
    getSingle.mockClear();
    getSingleFingerprint.mockClear();
    await deferChange(repository);
    expect(getSingle).not.toHaveBeenCalled();
    expect(getSingleFingerprint.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('applies recorded pending patches after restart and persists them on flush', async () => {
    const { repository, storage, createRepository } = await setup();
    await deferChange(repository);
    jest.clearAllTimers();
    expect(await storage.listPendingPatches(cacheKey)).toHaveLength(1);
    const restarted = createRepository();
    await flushPendingFolds(restarted);
    expect(await storage.getSingle(cacheKey)).toHaveProperty(
      'issues.0.status',
      'Done',
    );
    expect((await storage.listPendingPatches(cacheKey)) ?? []).toEqual([]);
  });

  it('flushes pending project changes to disk before shutdown resolves', async () => {
    const { repository, storage, setSingle } = await setup();
    await deferChange(repository);
    await flushPendingFolds(repository);
    expect(setSingle).toHaveBeenCalledTimes(1);
    expect(await storage.getSingle(cacheKey)).toHaveProperty(
      'issues.0.status',
      'Done',
    );
    expect((await storage.listPendingPatches(cacheKey)) ?? []).toEqual([]);
  });
});
