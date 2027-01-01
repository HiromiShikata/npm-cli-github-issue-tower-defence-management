import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import workerThreads from 'node:worker_threads';
import { ProjectIssuesCacheRepository } from './ProjectIssuesCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import * as projectIssuesCacheFoldWorker from './projectIssuesCacheFoldWorker';

type FoldOutcome =
  { status: 'folded'; appliedFileNames: string[] } | { status: 'lock-busy' };

type FoldWorker = {
  runProjectCacheFold(options: {
    cachePath: string;
    key: string;
  }): Promise<FoldOutcome>;
  resolveFoldWorkerPath(moduleFileName: string): string;
};

const isFoldWorker = (value: unknown): value is FoldWorker =>
  typeof value === 'object' &&
  value !== null &&
  'runProjectCacheFold' in value &&
  typeof value.runProjectCacheFold === 'function' &&
  'resolveFoldWorkerPath' in value &&
  typeof value.resolveFoldWorkerPath === 'function';

const worker = (): FoldWorker => {
  const workerPath = path.join(__dirname, 'projectIssuesCacheFoldWorker.ts');
  const loaded: unknown = fs.existsSync(workerPath)
    ? jest.requireActual('./projectIssuesCacheFoldWorker')
    : {};
  expect(isFoldWorker(loaded)).toBe(true);
  if (!isFoldWorker(loaded)) throw new Error('fold worker exports are missing');
  return loaded;
};

describe('project cache fold worker integration', () => {
  let cachePath: string;
  let storage: LocalStorageCacheRepository;
  const key = 'allIssues-project';

  beforeEach(() => {
    cachePath = fs.mkdtempSync(path.join(os.tmpdir(), 'project-cache-fold-'));
    storage = new LocalStorageCacheRepository(
      new LocalStorageRepository(),
      cachePath,
    );
  });

  afterEach(() => {
    fs.rmSync(cachePath, { recursive: true, force: true });
  });

  it('launches a real worker through the default repository fold path', async () => {
    await storage.setSingle(key, {
      issues: [{ itemId: 'item', status: 'Todo' }],
    });
    const mainThreadWrites = jest.spyOn(storage, 'setSingle');
    const inProcessFold = jest
      .spyOn(projectIssuesCacheFoldWorker, 'shouldRunFoldInProcess')
      .mockReturnValue(false);
    const RealWorker = workerThreads.Worker;
    const spawnedWorkers = jest
      .spyOn(workerThreads, 'Worker')
      .mockImplementation((fileName, options) => {
        const sourcePath =
          fileName instanceof URL ? fileName.pathname : fileName;
        return new RealWorker(
          `
            const fs = require('node:fs');
            const typescript = require('typescript');
            require.extensions['.ts'] = (loadedModule, sourceFileName) => {
              const source = fs.readFileSync(sourceFileName, 'utf8');
              const output = typescript.transpileModule(source, {
                compilerOptions: {
                  module: typescript.ModuleKind.CommonJS,
                  target: typescript.ScriptTarget.ES2022,
                  esModuleInterop: true,
                },
              }).outputText;
              loadedModule._compile(output, sourceFileName);
            };
            require(${JSON.stringify(sourcePath)});
          `,
          { ...options, eval: true },
        );
      });

    try {
      const repository = new ProjectIssuesCacheRepository(storage);
      await repository.patchIssueFields(
        'project',
        'item',
        { status: 'Done' },
        'deferred',
      );
      const writesBeforeFlush = mainThreadWrites.mock.calls.length;

      await repository.flushPendingFolds('project');

      expect(writesBeforeFlush).toBe(0);
      expect(spawnedWorkers).toHaveBeenCalledTimes(1);
      expect(mainThreadWrites).not.toHaveBeenCalled();
      expect(await storage.getSingle(key)).toEqual({
        issues: [{ itemId: 'item', status: 'Done' }],
      });
      expect((await storage.listPendingPatches(key)) ?? []).toEqual([]);
    } finally {
      spawnedWorkers.mockRestore();
      mainThreadWrites.mockRestore();
      inProcessFold.mockRestore();
    }
  });

  it('folds both pending files into latest.json, removes exactly those files and leaves no temporary files', async () => {
    await storage.setSingle(key, {
      issues: [{ itemId: 'item', status: 'Todo', story: null }],
    });
    const first = await storage.appendPendingPatch(key, {
      kind: 'issueFields',
      itemId: 'item',
      patch: { status: 'Done' },
    });
    const second = await storage.appendPendingPatch(key, {
      kind: 'issueFields',
      itemId: 'item',
      patch: { story: 'Story' },
    });
    const sentinelPath = path.join(cachePath, `${key}.pending`, 'keep.txt');
    fs.writeFileSync(sentinelPath, 'not a patch');
    const outcome = await worker().runProjectCacheFold({ cachePath, key });
    expect(outcome).toEqual({
      status: 'folded',
      appliedFileNames: [first, second],
    });
    expect(await storage.getSingle(key)).toEqual({
      issues: [{ itemId: 'item', status: 'Done', story: 'Story' }],
    });
    expect(fs.readdirSync(path.join(cachePath, `${key}.pending`))).toEqual([
      'keep.txt',
    ]);
    expect(fs.readdirSync(path.join(cachePath, key))).toEqual(['latest.json']);
    expect(fs.readFileSync(sentinelPath, 'utf8')).toBe('not a patch');
    expect(fs.readdirSync(cachePath).sort()).toEqual(
      [key, `${key}.pending`].sort(),
    );
  });

  it('returns lock-busy and writes nothing when another live owner holds the project lock', async () => {
    await storage.setSingle(key, {
      issues: [{ itemId: 'item', status: 'Todo' }],
    });
    const pendingFile = await storage.appendPendingPatch(key, {
      kind: 'issueFields',
      itemId: 'item',
      patch: { status: 'Done' },
    });
    const latestPath = path.join(cachePath, key, 'latest.json');
    const original = fs.readFileSync(latestPath, 'utf8');
    const originalStat = fs.statSync(latestPath, { bigint: true });
    await storage.withLock(key, async () => {
      const lockPath = path.join(cachePath, key, '.write.lock');
      const lock = fs.readFileSync(lockPath, 'utf8');
      expect(await worker().runProjectCacheFold({ cachePath, key })).toEqual({
        status: 'lock-busy',
      });
      expect(fs.readFileSync(lockPath, 'utf8')).toBe(lock);
      expect(fs.readFileSync(latestPath, 'utf8')).toBe(original);
      expect(fs.statSync(latestPath, { bigint: true })).toMatchObject({
        ino: originalStat.ino,
        size: originalStat.size,
        mtimeNs: originalStat.mtimeNs,
        ctimeNs: originalStat.ctimeNs,
      });
      expect(fs.readdirSync(path.join(cachePath, `${key}.pending`))).toEqual([
        pendingFile,
      ]);
      expect(fs.readdirSync(path.join(cachePath, key)).sort()).toEqual([
        '.write.lock',
        'latest.json',
      ]);
    });
  });

  it('preserves pending patch files and does not report folded when latest.json is absent', async () => {
    const pendingFiles = await Promise.all([
      storage.appendPendingPatch(key, {
        kind: 'issueFields',
        itemId: 'item',
        patch: { status: 'Done' },
      }),
      storage.appendPendingPatch(key, {
        kind: 'issueFields',
        itemId: 'item',
        patch: { story: 'Story' },
      }),
    ]);
    const pendingPaths = pendingFiles.map((fileName) =>
      path.join(cachePath, `${key}.pending`, fileName),
    );
    const originalContents = pendingPaths.map((filePath) =>
      fs.readFileSync(filePath, 'utf8'),
    );
    expect(fs.existsSync(path.join(cachePath, key, 'latest.json'))).toBe(false);

    const outcome = await worker().runProjectCacheFold({ cachePath, key });

    expect({
      pendingFilesStillExist: pendingPaths.map((filePath) =>
        fs.existsSync(filePath),
      ),
      reportedFolded: outcome.status === 'folded',
    }).toEqual({ pendingFilesStillExist: [true, true], reportedFolded: false });
    expect(
      pendingPaths.map((filePath) => fs.readFileSync(filePath, 'utf8')),
    ).toEqual(originalContents);
    expect(fs.existsSync(path.join(cachePath, key, 'latest.json'))).toBe(false);
  });

  it('resolves to a worker file present beside the production repository source', () => {
    const repositoryModulePath = path.join(
      __dirname,
      'ProjectIssuesCacheRepository.ts',
    );
    expect(
      fs.existsSync(worker().resolveFoldWorkerPath(repositoryModulePath)),
    ).toBe(true);
  });
});

describe('project cache fold worker path', () => {
  it('runs source modules in process and built modules in a worker', () => {
    const cases = [
      {
        moduleFileName: '/x/src/projectIssuesCache.ts',
        expected: true,
      },
      {
        moduleFileName: '/x/dist/projectIssuesCache.js',
        expected: false,
      },
    ];

    for (const { moduleFileName, expected } of cases) {
      expect(
        projectIssuesCacheFoldWorker.shouldRunFoldInProcess(moduleFileName),
      ).toBe(expected);
    }
  });

  it.each([
    {
      moduleFileName: '/x/dist/projectIssuesCache.js',
      expected: '/x/dist/projectIssuesCacheFoldWorker.js',
    },
    {
      moduleFileName: '/x/src/projectIssuesCache.ts',
      expected: '/x/src/projectIssuesCacheFoldWorker.ts',
    },
  ])(
    'preserves the extension of $moduleFileName',
    ({ moduleFileName, expected }) => {
      expect(worker().resolveFoldWorkerPath(moduleFileName)).toBe(expected);
    },
  );
});

describe('project cache full-board write management key', () => {
  let cachePath: string;
  let storage: LocalStorageCacheRepository;
  const key = 'allIssues-project';

  beforeEach(() => {
    cachePath = fs.mkdtempSync(path.join(os.tmpdir(), 'project-cache-write-'));
    storage = new LocalStorageCacheRepository(
      new LocalStorageRepository(),
      cachePath,
    );
  });

  afterEach(() => {
    fs.rmSync(cachePath, { recursive: true, force: true });
  });

  it('returns takenInPendingFileNames equal to the value written into the cache file', async () => {
    await storage.appendPendingPatch(key, {
      kind: 'issueFields',
      itemId: 'item',
      patch: { status: 'Done' },
    });

    const result = await projectIssuesCacheFoldWorker.runFullBoardWrite(
      storage,
      key,
      {
        cached: {
          lastFetchedAt: '2027-01-01T00:00:00.000Z',
          lastFullFetchAt: '2027-01-01T00:00:00.000Z',
          project: {
            id: 'PVT_fold_worker',
            url: 'https://github.com/users/example/projects/1',
            databaseId: 1,
            name: 'Fold worker board',
            status: { name: 'Status', fieldId: 'status', statuses: [] },
            nextActionDate: null,
            nextActionHour: null,
            story: {
              name: 'Story',
              fieldId: 'story',
              databaseId: 2,
              stories: [],
              workflowManagementStory: {
                id: 'workflow-story',
                name: 'Workflow story',
              },
            },
            remainingEstimationMinutes: null,
            dependedIssueUrlSeparatedByComma: null,
            completionDate50PercentConfidence: null,
            agent: null,
          },
          issues: [
            {
              nameWithOwner: 'example/repo',
              number: 1,
              title: 'Fold worker issue',
              state: 'OPEN',
              status: 'Todo',
              story: null,
              nextActionDate: null,
              nextActionHour: null,
              estimationMinutes: null,
              dependedIssueUrls: [],
              completionDate50PercentConfidence: null,
              url: 'https://github.com/example/repo/issues/1',
              assignees: [],
              labels: [],
              org: 'example',
              repo: 'repo',
              body: 'body',
              itemId: 'item',
              isPr: false,
              isInProgress: false,
              isClosed: false,
              createdAt: new Date('2027-01-01T00:00:00.000Z'),
              author: 'author',
              closingIssueReferenceUrls: [],
              plainCrossRepoIssueReferenceUrls: [],
              agent: null,
              stateReason: null,
            },
          ],
          storyIssueUrlByOptionName: {},
          storyOptions: [],
          itemUpdatedAtByItemId: {},
        },
        pendingFileNamesBeforeFetch: [],
        knownPendingFileNames: [],
        expectedFingerprint: null,
      },
    );

    const fileRaw: unknown = JSON.parse(
      fs.readFileSync(path.join(cachePath, key, 'latest.json'), 'utf8'),
    );
    const fileTakenInPendingFileNames =
      typeof fileRaw === 'object' &&
      fileRaw !== null &&
      'takenInPendingFileNames' in fileRaw
        ? fileRaw.takenInPendingFileNames
        : undefined;
    expect(result.takenInPendingFileNames).toStrictEqual(
      fileTakenInPendingFileNames,
    );
  });
});
