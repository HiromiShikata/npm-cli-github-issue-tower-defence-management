import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { Worker, testThread } from 'node:worker_threads';
import { mock } from 'jest-mock-extended';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { Project } from '../../../domain/entities/Project';
import { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import { LocalStorageRepository } from '../LocalStorageRepository';
import { ProjectIssuesCacheRepository } from '../ProjectIssuesCacheRepository';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { RestIssueRepository } from './RestIssueRepository';
import type {
  GraphqlProjectItemRepository,
  ProjectItem,
} from './GraphqlProjectItemRepository';
import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';

type ThreadScope = {
  data: unknown;
  port: EventEmitter & {
    postMessage: (value: unknown) => void;
    close: () => void;
  };
};

declare module 'node:worker_threads' {
  export const testThread: AsyncLocalStorage<ThreadScope>;
}

jest.mock('node:worker_threads', () => {
  const actual = jest.requireActual<typeof import('node:worker_threads')>(
    'node:worker_threads',
  );
  const { AsyncLocalStorage } =
    jest.requireActual<typeof import('node:async_hooks')>('node:async_hooks');
  const thread = new AsyncLocalStorage<ThreadScope>();
  return {
    ...actual,
    Worker: jest.fn(),
    testThread: thread,
    get isMainThread() {
      return !thread.getStore();
    },
    get workerData() {
      return thread.getStore()?.data;
    },
    get parentPort() {
      return thread.getStore()?.port ?? null;
    },
  };
});
jest.mock('../projectIssuesCacheFoldWorker', () => ({
  ...jest.requireActual<typeof import('../projectIssuesCacheFoldWorker')>(
    '../projectIssuesCacheFoldWorker',
  ),
  shouldRunFoldInProcess: () => false,
}));
jest.mock('../LocalStorageRepository', () => {
  const actual = jest.requireActual<typeof import('../LocalStorageRepository')>(
    '../LocalStorageRepository',
  );
  return {
    ...actual,
    LocalStorageRepository: class extends actual.LocalStorageRepository {
      readProcessStartTime = () => 'constructed-process';
    },
  };
});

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

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
};

const isIssue = (value: unknown): value is { itemId: string } =>
  typeof value === 'object' &&
  value !== null &&
  'itemId' in value &&
  typeof value.itemId === 'string';

const issueBatches = (value: unknown): Array<Array<{ itemId: string }>> => {
  if (Array.isArray(value)) {
    const values: unknown[] = value;
    if (values.length > 0 && values.every(isIssue)) return [values];
    return values.flatMap(issueBatches);
  }
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(issueBatches);
};

const rawCache = (filename: string): unknown =>
  JSON.parse(fs.readFileSync(filename, 'utf8'));

const buildRepository = async (offload = true, issueCount = 1) => {
  const cacheHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-sync-'));
  const storage = new LocalStorageRepository();
  jest
    .spyOn(storage, 'readProcessStartTime')
    .mockReturnValue('constructed-process');
  const cache = new LocalStorageCacheRepository(storage, cacheHome);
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
  graphql.fetchProjectItemsLight.mockResolvedValue({
    lightItems: [],
    inconsistencyMessage: null,
  });
  const construct = () =>
    new ApiV3CheerioRestIssueRepository(
      mock<ApiV3IssueRepository>(),
      mock<RestIssueRepository>(),
      graphql,
      cache,
      projects,
      dates,
      storage,
      'dummy',
      undefined,
      undefined,
      undefined,
      offload,
    );
  const repository = construct();
  const previous = {
    lastFetchedAt: previousFetch,
    lastFullFetchAt: previousFetch,
    project,
    issues: items.map((item) =>
      repository.convertProjectItemToIssue({
        ...item,
        title: 'Previously stored issue',
      }),
    ),
    storyIssueUrlByOptionName: {},
    storyOptions: [],
    itemUpdatedAtByItemId: Object.fromEntries(
      items.map((item) => [item.id, item.updatedAt]),
    ),
  };
  await cache.setSingle(key, previous);
  const filename = path.join(cacheHome, key, 'latest.json');
  const initialBytes = fs.readFileSync(filename, 'utf8');
  const writes = jest.spyOn(cache, 'setSingle');
  const appends = jest.spyOn(cache, 'appendPendingPatch');
  const reads = jest.spyOn(storage, 'read');
  const mainEffects = {
    fullWrites: 0,
    serializations: 0,
    fileWrites: 0,
    replacements: 0,
  };
  const stringify = JSON.stringify;
  jest
    .spyOn(JSON, 'stringify')
    .mockImplementation((...args: Parameters<typeof JSON.stringify>) => {
      if (!testThread.getStore() && issueBatches(args[0]).length > 0)
        mainEffects.serializations++;
      return stringify(...args);
    });
  const workerEffects = { fullWrites: 0 };
  const writeFile = fs.writeFileSync;
  jest
    .spyOn(fs, 'writeFileSync')
    .mockImplementation((...args: Parameters<typeof fs.writeFileSync>) => {
      if (String(args[0]).startsWith(filename)) {
        if (testThread.getStore()) workerEffects.fullWrites++;
        else mainEffects.fullWrites++;
      }
      if (!testThread.getStore() && String(args[0]).includes('.json'))
        mainEffects.fileWrites++;
      return writeFile(...args);
    });
  const rename = fs.renameSync;
  jest
    .spyOn(fs, 'renameSync')
    .mockImplementation((...args: Parameters<typeof fs.renameSync>) => {
      if (!testThread.getStore() && String(args[1]).includes('.json'))
        mainEffects.replacements++;
      return rename(...args);
    });
  return {
    repository,
    construct,
    cache,
    storage,
    graphql,
    dates,
    items,
    previous,
    filename,
    initialBytes,
    writes,
    appends,
    reads,
    mainEffects,
    workerEffects,
    dispose: () => fs.rmSync(cacheHome, { recursive: true, force: true }),
    flush: () =>
      repository['projectIssuesCacheRepository'].flushPendingFolds(project.id),
  };
};

type Harness = Awaited<ReturnType<typeof buildRepository>>;
let harness: Harness;
let messages: unknown[];
let workerGate: ReturnType<typeof deferred<void>>;
let workerRuns: Promise<void>[];
let workerInstances: Worker[];
let failReplacement: boolean;

const drain = async () => {
  for (let index = 0; index < 50; index++) await Promise.resolve();
};

const settle = async (sync: Promise<unknown>) => {
  await sync;
  await harness.flush();
  await Promise.all(workerRuns);
};

describe('console full-board worker write', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: new Date(now) });
    messages = [];
    workerRuns = [];
    workerInstances = [];
    workerGate = deferred<void>();
    failReplacement = false;
    jest.mocked(Worker).mockImplementation((workerFile, options) => {
      const worker = mock<Worker>();
      workerInstances.push(worker);
      const events = new EventEmitter();
      worker.once.mockImplementation((event, listener) => {
        events.once(event, listener);
        return worker;
      });
      worker.on.mockImplementation((event, listener) => {
        events.on(event, listener);
        return worker;
      });
      let terminated = false;
      const port = Object.assign(new EventEmitter(), {
        postMessage: (value: unknown) => {
          events.emit('message', value);
          if (port.listenerCount('message') === 0) events.emit('exit', 0);
        },
        close: () => {
          events.emit('exit', 0);
        },
      });
      worker.postMessage.mockImplementation((message: unknown) => {
        messages.push(structuredClone(message));
        void workerGate.promise.then(() =>
          testThread.run({ data: options?.workerData, port }, () =>
            port.emit('message', structuredClone(message)),
          ),
        );
      });
      worker.terminate.mockImplementation(async () => {
        terminated = true;
        events.emit('exit', 1);
        return 1;
      });
      worker.unref.mockReturnValue(undefined);
      const running = workerGate.promise
        .then(() => {
          if (terminated) return;
          if (failReplacement) {
            events.emit('error', new Error('disk full'));
            return;
          }
          testThread.run({ data: options?.workerData, port }, () => {
            jest.isolateModules(() => {
              jest.requireActual(String(workerFile));
            });
          });
        })
        .catch((error: unknown) => {
          events.emit('error', error);
        });
      workerRuns.push(running);
      return worker;
    });
  });
  afterEach(async () => {
    workerGate.resolve();
    await Promise.all(workerRuns);
    jest.clearAllTimers();
    jest.restoreAllMocks();
    harness?.dispose();
    jest.useRealTimers();
  });

  it('offloads console full writes', async () => {
    harness = await buildRepository();
    workerGate.resolve();
    await settle(harness.repository.getAllIssues(project.id));

    expect(harness.mainEffects.fullWrites).toBe(0);
    expect(harness.mainEffects.serializations).toBe(0);
    expect(harness.mainEffects.fileWrites).toBe(0);
    expect(harness.mainEffects.replacements).toBe(0);
    expect(Worker).toHaveBeenCalled();
    expect(harness.workerEffects.fullWrites).toBe(1);
    expect(rawCache(harness.filename)).toMatchObject({
      lastFetchedAt: now,
      issues: [expect.objectContaining({ title: 'Fetched issue' })],
    });
  });

  it('does not rewrite unchanged boards', async () => {
    harness = await buildRepository();
    harness.graphql.fetchProjectItems.mockResolvedValue({
      issues: harness.items.map((item) => ({
        ...item,
        title: 'Previously stored issue',
      })),
      inconsistencyMessage: null,
    });
    const before = fs.statSync(harness.filename, { bigint: true });
    const rename = jest.mocked(fs.renameSync);
    workerGate.resolve();
    await settle(harness.repository.getAllIssues(project.id));

    expect(harness.writes).not.toHaveBeenCalled();
    expect(
      rename.mock.calls.filter(([, target]) => target === harness.filename),
    ).toHaveLength(0);
    expect(fs.statSync(harness.filename, { bigint: true }).ino).toBe(
      before.ino,
    );
    expect(fs.readFileSync(harness.filename, 'utf8')).toBe(
      harness.initialBytes,
    );
  });

  it.each([
    {
      name: 'Status notification',
      stage: 'read',
      patch: { status: 'Blocked' },
    },
    {
      name: 'operator write',
      stage: 'read',
      patch: { story: 'Operator story' },
    },
    {
      name: 'Status notification',
      stage: 'write',
      patch: { status: 'Blocked' },
    },
    {
      name: 'operator write',
      stage: 'write',
      patch: { story: 'Operator story' },
    },
  ])('keeps $name during a stale $stage', async ({ patch, stage }) => {
    harness = await buildRepository();
    const fetch = deferred<{
      issues: ProjectItem[];
      inconsistencyMessage: null;
    }>();
    const fetchStarted = deferred<void>();
    harness.graphql.fetchProjectItems.mockImplementationOnce(() => {
      fetchStarted.resolve();
      return fetch.promise;
    });
    const syncing = harness.repository.getAllIssues(project.id);
    await fetchStarted.promise;
    const changes = new ProjectIssuesCacheRepository(harness.cache);
    if (stage === 'read')
      await changes.patchIssueFields(project.id, 'item-1', patch, 'deferred');
    fetch.resolve({ issues: harness.items, inconsistencyMessage: null });
    await drain();
    const flushing = harness.flush();
    await drain();
    expect(Worker).toHaveBeenCalled();
    if (stage === 'write')
      await changes.patchIssueFields(project.id, 'item-1', patch, 'deferred');
    harness.reads.mockClear();
    workerGate.resolve();
    await settle(syncing);
    await flushing;
    expect(
      await harness.repository['projectIssuesCacheRepository'].read(project.id),
    ).toMatchObject({ issues: [expect.objectContaining(patch)] });
    if (stage === 'write') {
      expect(
        harness.reads.mock.calls.filter(([file]) => file === harness.filename),
      ).toHaveLength(1);
      await harness.repository['projectIssuesCacheRepository'].read(project.id);
      expect(
        harness.reads.mock.calls.filter(([file]) => file === harness.filename),
      ).toHaveLength(1);
    }

    expect(
      await new ProjectIssuesCacheRepository(harness.cache).read(project.id),
    ).toMatchObject({
      issues: [expect.objectContaining({ title: 'Fetched issue', ...patch })],
    });
  });

  it('keeps failed writes and retries with board diagnostics', async () => {
    harness = await buildRepository();
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
    failReplacement = true;
    workerGate.resolve();
    await settle(harness.repository.getAllIssues(project.id)).catch(() => {});

    expect(fs.readFileSync(harness.filename, 'utf8')).toBe(
      harness.initialBytes,
    );
    expect(errorLog.mock.calls.flat().map(String).join(' ')).toContain(
      project.id,
    );
    expect(errorLog.mock.calls.flat().map(String).join(' ')).toContain(
      'disk full',
    );
    failReplacement = false;
    await settle(
      harness.repository.getAllIssues(project.id, { refresh: true }),
    );
    expect(rawCache(harness.filename)).toMatchObject({
      lastFetchedAt: now,
      issues: [expect.objectContaining({ title: 'Fetched issue' })],
    });
  });

  it('replays changes after interrupted writes on restart', async () => {
    harness = await buildRepository();
    const syncing = harness.repository.getAllIssues(project.id);
    await drain();
    const flushing = harness.flush().catch(() => {});
    await drain();
    expect(rawCache(harness.filename)).toMatchObject({
      lastFetchedAt: previousFetch,
    });
    const appendsBeforeRestart = harness.appends.mock.calls.length;
    for (const worker of workerInstances) await worker.terminate();
    await syncing.catch(() => {});
    await flushing;
    const restarted = harness.construct();
    workerGate.resolve();
    harness.graphql.fetchProjectItems.mockClear();
    await restarted.getAllIssues(project.id);
    expect(harness.graphql.fetchProjectItems).toHaveBeenCalledWith(project.id);
    await restarted['projectIssuesCacheRepository'].flushPendingFolds(
      project.id,
    );
    expect(appendsBeforeRestart).toBe(0);
    expect(rawCache(harness.filename)).toMatchObject({
      issues: [expect.objectContaining({ title: 'Fetched issue' })],
    });
  });

  it.each([500, 501, 3000])(
    'sends %i issues in bounded messages without disk hand-off',
    async (count) => {
      harness = await buildRepository(true, count);
      workerGate.resolve();
      await settle(harness.repository.getAllIssues(project.id));
      const batches = messages.flatMap(issueBatches);

      expect(harness.appends).not.toHaveBeenCalled();
      expect(harness.mainEffects).toEqual({
        fullWrites: 0,
        serializations: 0,
        fileWrites: 0,
        replacements: 0,
      });
      expect(batches.length).toBeGreaterThan(0);
      expect(batches.every((batch) => batch.length <= 500)).toBe(true);
      expect(
        batches
          .flat()
          .map((issue) => issue.itemId)
          .sort(),
      ).toEqual(harness.items.map((item) => item.id).sort());
    },
  );

  it('reads the cache file once after a full-board write and reuses the loaded copy', async () => {
    harness = await buildRepository();
    workerGate.resolve();
    await settle(harness.repository.getAllIssues(project.id));
    harness.reads.mockClear();
    await settle(
      harness.repository.getAllIssues(project.id, { refresh: true }),
    );

    harness.reads.mockClear();
    expect(
      await harness.repository['projectIssuesCacheRepository'].read(project.id),
    ).toMatchObject({
      issues: [expect.objectContaining({ title: 'Fetched issue' })],
    });
    const reads = harness.reads.mock.calls.filter(
      ([file]) => file === harness.filename,
    );
    expect(reads.length).toBeLessThanOrEqual(1);
    harness.reads.mockClear();
    await harness.repository['projectIssuesCacheRepository'].read(project.id);
    expect(
      harness.reads.mock.calls.filter(([file]) => file === harness.filename),
    ).toHaveLength(0);
  });

  it('reloads unknown external replacements', async () => {
    harness = await buildRepository();
    workerGate.resolve();
    await settle(harness.repository.getAllIssues(project.id));
    const external = new LocalStorageCacheRepository(
      new LocalStorageRepository(),
      harness.cache.cachePath,
    );
    await external.setSingle(key, {
      ...harness.previous,
      issues: harness.previous.issues.map((issue) => ({
        ...issue,
        title: 'External writer',
      })),
    });
    harness.reads.mockClear();
    expect(
      await harness.repository['projectIssuesCacheRepository'].read(project.id),
    ).toMatchObject({
      issues: [expect.objectContaining({ title: 'External writer' })],
    });
    expect(
      harness.reads.mock.calls.filter(([file]) => file === harness.filename),
    ).toHaveLength(1);
  });

  it('keeps non-console direct full writes', async () => {
    harness = await buildRepository(false);
    await harness.repository.getAllIssues(project.id);

    expect(harness.writes).toHaveBeenCalledTimes(1);
    expect(harness.mainEffects.fullWrites).toBe(1);
    expect(harness.appends).not.toHaveBeenCalled();
    expect(Worker).not.toHaveBeenCalled();
    expect(rawCache(harness.filename)).toMatchObject({
      issues: [expect.objectContaining({ title: 'Fetched issue' })],
    });
  });
});
