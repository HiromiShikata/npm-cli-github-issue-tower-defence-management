import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Issue } from '../../domain/entities/Issue';
import { LocalStorageRepository } from './LocalStorageRepository';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import {
  CachedProjectIssues,
  ProjectIssuesCacheRepository,
} from './ProjectIssuesCacheRepository';
type FoldOutcome =
  { status: 'folded'; appliedFileNames: string[] } | { status: 'lock-busy' };
type Repository = Omit<ProjectIssuesCacheRepository, 'patchIssueFields'> & {
  patchIssueFields(
    ...args: [
      ...Parameters<ProjectIssuesCacheRepository['patchIssueFields']>,
      writeMode?: 'immediate' | 'deferred',
    ]
  ): Promise<void>;
  flushPendingFolds?: (projectId?: string) => Promise<void>;
};
const RepositoryConstructor: new (
  storage: ConstructorParameters<typeof ProjectIssuesCacheRepository>[0],
  options?: { runFold: (key: string) => Promise<FoldOutcome> },
) => Repository = ProjectIssuesCacheRepository;
import { withInMemoryPendingPatches } from './projectIssuesCacheTestHelper';

const projectId = 'project';
const key = `allIssues-${projectId}`;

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
  issues: Array.from({ length: 1_300 }, (_, index): Issue => ({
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
    body: 'Issue details. '.repeat(200),
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    author: 'example',
    closingIssueReferenceUrls: [],
    plainCrossRepoIssueReferenceUrls: [],
    agent: null,
    stateReason: null,
  })),
  storyIssueUrlByOptionName: {},
  storyOptions: [],
  itemUpdatedAtByItemId: {},
});

const flushPendingFolds = (repository: Repository): Promise<void> => {
  if (repository.flushPendingFolds === undefined)
    return Promise.reject(new Error('flushPendingFolds export is missing'));
  return repository.flushPendingFolds(projectId);
};

describe('project cache request disk operation counts', () => {
  let cachePath: string;

  beforeEach(() => {
    cachePath = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-request-counts-'));
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    fs.rmSync(cachePath, { recursive: true, force: true });
  });

  const setup = async () => {
    const disk = new LocalStorageRepository();
    const storage = new LocalStorageCacheRepository(disk, cachePath);
    await storage.setSingle(key, initialCache());
    const getSingle = jest.spyOn(storage, 'getSingle');
    const setSingle = jest.spyOn(storage, 'setSingle');
    const appendPendingPatch = jest.spyOn(storage, 'appendPendingPatch');
    const write = jest.spyOn(disk, 'write');
    const dependencies = {
      ...withInMemoryPendingPatches(storage),
      appendPendingPatch: storage.appendPendingPatch,
      listPendingPatches: storage.listPendingPatches,
      removePendingPatches: storage.removePendingPatches,
    };
    const runFold = jest.fn(async (cacheKey: string): Promise<FoldOutcome> => {
      const folder = new ProjectIssuesCacheRepository(dependencies);
      return folder.withLock(projectId, async (session) => {
        const pending = (await dependencies.listPendingPatches(cacheKey)) ?? [];
        const raw = await session.readRaw();
        if (raw === null) throw new Error('expected base project cache');
        await session.writeRaw(raw);
        return {
          status: 'folded',
          appliedFileNames: pending.map(({ fileName }) => fileName),
        };
      });
    });
    const repository = new RepositoryConstructor(dependencies, {
      runFold,
    });
    return {
      storage,
      repository,
      runFold,
      getSingle,
      setSingle,
      appendPendingPatch,
      write,
    };
  };

  it('appends one deferred status patch with at most one full read and zero full writes on the request path', async () => {
    const {
      repository,
      runFold,
      getSingle,
      setSingle,
      appendPendingPatch,
      write,
    } = await setup();
    const latestPath = path.join(cachePath, key, 'latest.json');
    const original = fs.readFileSync(latestPath, 'utf8');

    await repository.patchIssueFields(
      projectId,
      'item-0',
      { status: 'Done' },
      'deferred',
    );

    expect(getSingle.mock.calls.length).toBeLessThanOrEqual(1);

    expect(setSingle).toHaveBeenCalledTimes(0);
    expect(runFold).toHaveBeenCalledTimes(0);
    expect(appendPendingPatch.mock.calls.length).toBeLessThanOrEqual(1);
    const pendingFiles = fs.readdirSync(path.join(cachePath, `${key}.pending`));
    expect(pendingFiles).toHaveLength(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toBe(
      path.join(cachePath, `${key}.pending`, `${pendingFiles[0]}.tmp`),
    );
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(cachePath, `${key}.pending`, pendingFiles[0]),
          'utf8',
        ),
      ),
    ).toEqual({
      kind: 'issueFields',
      itemId: 'item-0',
      patch: { status: 'Done' },
    });
    expect(fs.readFileSync(latestPath, 'utf8')).toBe(original);
  });

  it('writes the full issue list exactly once when flushing a batch of deferred changes', async () => {
    const { repository, storage, runFold, setSingle, write } = await setup();
    for (let index = 0; index < 10; index += 1) {
      await repository.patchIssueFields(
        projectId,
        `item-${index}`,
        { status: 'Done' },
        'deferred',
      );
    }
    expect(setSingle).toHaveBeenCalledTimes(0);
    write.mockClear();

    await flushPendingFolds(repository);

    expect(runFold).toHaveBeenCalledTimes(1);
    expect(runFold).toHaveBeenCalledWith(key);
    expect(setSingle).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(path.dirname(write.mock.calls[0][0])).toBe(
      path.join(cachePath, key),
    );
    expect((await storage.listPendingPatches(key)) ?? []).toEqual([]);
    const folded = await repository.read(projectId);
    expect(folded?.issues).toHaveLength(1_300);
    expect(folded?.issues.slice(0, 10).map(({ status }) => status)).toEqual(
      Array(10).fill('Done'),
    );
    expect(folded?.issues[10].status).toBe('Todo by human');
  });
});
