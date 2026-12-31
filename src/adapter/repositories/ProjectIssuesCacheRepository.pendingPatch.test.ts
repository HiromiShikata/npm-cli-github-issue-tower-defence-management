import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import {
  ProjectIssuesCacheRepository,
  ProjectIssuesCacheSession,
  ProjectIssuesCacheDependencies,
  readProjectCacheWithPendingPatches,
  isUnknownArray,
} from './ProjectIssuesCacheRepository';
import {
  LocalStorageCacheRepository,
  ProjectCacheLockBusyError,
} from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';

const readIssues = (raw: object | null): Array<Record<string, unknown>> => {
  const candidate: unknown =
    raw !== null && 'issues' in raw ? raw.issues : null;
  if (!isUnknownArray(candidate)) throw new Error('cache has no issues array');
  return candidate.filter(
    (item): item is Record<string, unknown> =>
      typeof item === 'object' && item !== null,
  );
};

const buildRepository = (options?: {
  raw?: unknown;
  pending?: Array<{ fileName: string; payload: unknown }>;
  acquired?: boolean;
}) => {
  const state: {
    raw: unknown;
    pending: Array<{ fileName: string; payload: unknown }>;
  } = {
    raw: options?.raw ?? null,
    pending: options?.pending ?? [],
  };
  const cache = mock<LocalStorageCacheRepository>();
  cache.getSingle.mockImplementation(async () => state.raw);
  cache.setSingle.mockImplementation(async (_key, value) => {
    state.raw = value;
  });
  cache.withLock.mockImplementation(
    async (_key, fn, _sleep, _now, acquireTimeoutMs) => {
      if (options?.acquired === false && acquireTimeoutMs === 0)
        throw new ProjectCacheLockBusyError('busy');
      return fn();
    },
  );
  cache.appendPendingPatch.mockImplementation(async (_key, payload) => {
    const fileName = `pending-${state.pending.length}`;
    state.pending.push({ fileName, payload });
    return fileName;
  });
  cache.listPendingPatches.mockImplementation(async () => [...state.pending]);
  cache.removePendingPatches.mockImplementation(async (_key, fileNames) => {
    state.pending = state.pending.filter(
      (patch) => !fileNames.includes(patch.fileName),
    );
  });
  const repository = new ProjectIssuesCacheRepository(cache);
  return { repository, cache, state };
};

describe('ProjectIssuesCacheRepository pending issue operations', () => {
  const buildRealCache = () => {
    const cachePath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-issues-cache-race-'),
    );
    const localStorageRepository = new LocalStorageRepository();
    const cache = new LocalStorageCacheRepository(
      localStorageRepository,
      cachePath,
    );
    return { cache, cachePath };
  };

  const cacheRaw = {
    issues: [{ itemId: 'item-1', status: 'Todo' }],
  };

  test.each([
    { name: 'the body is read before pending files', bodyFirst: true },
    { name: 'pending files are read before the body', bodyFirst: false },
  ])(
    'returns the merged value when the merge finishes during the read and $name',
    async ({ bodyFirst }) => {
      const { cache, cachePath } = buildRealCache();
      const key = 'allIssues-race-project';
      try {
        await cache.setSingle(key, cacheRaw);
        const pendingFileName = await cache.appendPendingPatch(key, {
          kind: 'issueFields',
          itemId: 'item-1',
          patch: { status: 'Changed' },
        });
        const oldBody = await cache.getSingle(key);
        const pendingSnapshot = await cache.listPendingPatches(key);
        const merge = async (): Promise<void> => {
          await cache.setSingle(key, {
            issues: [{ itemId: 'item-1', status: 'Changed' }],
          });
          await cache.removePendingPatches(key, [pendingFileName]);
        };
        let merged = false;
        const dependencies = {
          getSingleFingerprint: async () => null,
          getSingle: async (requestedKey: string): Promise<unknown> => {
            const value = await cache.getSingle(requestedKey);
            if (bodyFirst && !merged) {
              merged = true;
              await merge();
            }
            return value;
          },
          setSingle: cache.setSingle,
          withLock: cache.withLock,
          appendPendingPatch: cache.appendPendingPatch,
          listPendingPatches: async (requestedKey: string) => {
            const value = await cache.listPendingPatches(requestedKey);
            if (!bodyFirst && !merged) {
              merged = true;
              await merge();
            }
            return value;
          },
          removePendingPatches: cache.removePendingPatches,
        };
        const repository = new ProjectIssuesCacheRepository(dependencies);

        await expect(repository.readRaw('race-project')).resolves.toEqual({
          issues: [{ itemId: 'item-1', status: 'Changed' }],
        });
        expect(oldBody).toEqual(cacheRaw);
        expect(pendingSnapshot).toHaveLength(1);
      } finally {
        fs.rmSync(cachePath, { recursive: true, force: true });
      }
    },
  );

  test('does not reapply a merged pending value over a newer public write', async () => {
    const { cache, cachePath } = buildRealCache();
    const key = 'allIssues-newer-value-project';
    try {
      await cache.setSingle(key, cacheRaw);
      await cache.appendPendingPatch(key, {
        kind: 'issueFields',
        itemId: 'item-1',
        patch: { status: 'Changed' },
      });
      const dependencies = {
        getSingleFingerprint: async () => null,
        getSingle: cache.getSingle,
        setSingle: cache.setSingle,
        withLock: cache.withLock,
        appendPendingPatch: cache.appendPendingPatch,
        listPendingPatches: cache.listPendingPatches,
        removePendingPatches: async (): Promise<void> => {},
      };
      const repository = new ProjectIssuesCacheRepository(dependencies);

      await repository.withLock(
        key.slice('allIssues-'.length),
        async (session) => {
          const raw = await session.readRaw();
          if (raw === null) throw new Error('expected a cache body');
          await session.writeRaw(raw);
        },
      );
      await repository.withLock(
        key.slice('allIssues-'.length),
        async (session) => {
          await session.readRaw();
          await session.writeRaw({
            issues: [{ itemId: 'item-1', status: 'Newer' }],
          });
        },
      );

      await expect(
        repository.readRaw(key.slice('allIssues-'.length)),
      ).resolves.toEqual({
        issues: [{ itemId: 'item-1', status: 'Newer' }],
      });
    } finally {
      fs.rmSync(cachePath, { recursive: true, force: true });
    }
  });

  test.each([
    { name: 'pending files remain', removePendingPatches: false },
    { name: 'pending files are removed', removePendingPatches: true },
  ])(
    'returns the later pending value after a lock holder folds both changes while the read is in progress and $name',
    async ({ removePendingPatches }) => {
      const { cache, cachePath } = buildRealCache();
      const projectId = 'pending-read-race-project';
      const key = `allIssues-${projectId}`;
      try {
        await cache.setSingle(key, {
          issues: [{ itemId: 'item-1', status: 'Initial' }],
        });
        await cache.appendPendingPatch(key, {
          kind: 'issueFields',
          itemId: 'item-1',
          patch: { status: 'A' },
        });

        let firstBodyRead = true;
        const foldingDependencies: ProjectIssuesCacheDependencies = {
          getSingleFingerprint: async () => null,
          getSingle: cache.getSingle,
          setSingle: cache.setSingle,
          withLock: cache.withLock,
          appendPendingPatch: cache.appendPendingPatch,
          listPendingPatches: cache.listPendingPatches,
          removePendingPatches: removePendingPatches
            ? cache.removePendingPatches
            : async (): Promise<void> => {},
        };
        const foldingRepository = new ProjectIssuesCacheRepository(
          foldingDependencies,
        );
        const readerDependencies: ProjectIssuesCacheDependencies = {
          getSingleFingerprint: async () => null,
          getSingle: async (requestedKey) => {
            if (firstBodyRead) {
              firstBodyRead = false;
              await cache.appendPendingPatch(requestedKey, {
                kind: 'issueFields',
                itemId: 'item-1',
                patch: { status: 'B' },
              });
              await foldingRepository.withLock(projectId, async (session) => {
                const raw = await session.readRaw();
                if (raw === null) throw new Error('expected a cache body');
                await session.writeRaw(raw);
              });
            }
            return cache.getSingle(requestedKey);
          },
          setSingle: cache.setSingle,
          withLock: cache.withLock,
          appendPendingPatch: cache.appendPendingPatch,
          listPendingPatches: cache.listPendingPatches,
          removePendingPatches: removePendingPatches
            ? cache.removePendingPatches
            : async (): Promise<void> => {},
        };

        await expect(
          new ProjectIssuesCacheRepository(readerDependencies).readRaw(
            projectId,
          ),
        ).resolves.toEqual({
          issues: [{ itemId: 'item-1', status: 'B' }],
        });
      } finally {
        fs.rmSync(cachePath, { recursive: true, force: true });
      }
    },
  );

  test('does not reapply an older pending value after a newer source write and a later fold', async () => {
    const { cache, cachePath } = buildRealCache();
    const projectId = 'pending-source-write-project';
    const key = `allIssues-${projectId}`;
    try {
      await cache.setSingle(key, {
        issues: [{ itemId: 'item-1', status: 'Initial' }],
      });
      await cache.appendPendingPatch(key, {
        kind: 'issueFields',
        itemId: 'item-1',
        patch: { status: 'A' },
      });
      const dependencies: ProjectIssuesCacheDependencies = {
        getSingleFingerprint: async () => null,
        getSingle: cache.getSingle,
        setSingle: cache.setSingle,
        withLock: cache.withLock,
        appendPendingPatch: cache.appendPendingPatch,
        listPendingPatches: cache.listPendingPatches,
        removePendingPatches: async (): Promise<void> => {},
      };
      const repository = new ProjectIssuesCacheRepository(dependencies);

      await repository.withLock(projectId, async (session) => {
        const raw = await session.readRaw();
        if (raw === null) throw new Error('expected a cache body');
        await session.writeRaw({
          ...raw,
          issues: [{ itemId: 'item-1', status: 'Source' }],
        });
      });

      await expect(repository.readRaw(projectId)).resolves.toEqual({
        issues: [{ itemId: 'item-1', status: 'Source' }],
      });

      await repository.withLock(projectId, async (session) => {
        const raw = await session.readRaw();
        if (raw === null) throw new Error('expected a cache body');
        await session.writeRaw(raw);
      });

      await expect(repository.readRaw(projectId)).resolves.toEqual({
        issues: [{ itemId: 'item-1', status: 'Source' }],
      });
    } finally {
      fs.rmSync(cachePath, { recursive: true, force: true });
    }
  });

  test('keeps the newest body after every bounded pending read attempt observes a removed file', async () => {
    const pendingPayload = (itemId: string, status: string) => ({
      kind: 'issueFields',
      itemId,
      patch: { status },
    });
    const pendingSnapshots = [
      [{ fileName: 'p1.json', payload: pendingPayload('item-1', 'old-1') }],
      [{ fileName: 'p2.json', payload: pendingPayload('item-1', 'old-2') }],
      [{ fileName: 'p2.json', payload: pendingPayload('item-1', 'old-2') }],
      [{ fileName: 'p3.json', payload: pendingPayload('item-1', 'old-3') }],
      [{ fileName: 'p3.json', payload: pendingPayload('item-1', 'old-3') }],
      [
        { fileName: 'p4.json', payload: pendingPayload('item-1', 'later') },
        { fileName: 'p5.json', payload: pendingPayload('item-2', 'pending') },
      ],
    ];
    let pendingListReadCount = 0;
    let bodyReadCount = 0;
    let body: object = {
      issues: [
        { itemId: 'item-1', status: 'initial' },
        { itemId: 'item-2', status: 'Todo' },
      ],
    };
    const dependencies: ProjectIssuesCacheDependencies = {
      getSingleFingerprint: async () => null,
      getSingle: jest.fn(async () => {
        const bodyBeforeWrite = body;
        if (bodyReadCount === 0) {
          body = {
            issues: [
              { itemId: 'item-1', status: 'value-1' },
              { itemId: 'item-2', status: 'Todo' },
            ],
            takenInPendingFileNames: ['p1.json'],
          };
        } else if (bodyReadCount === 1) {
          body = {
            issues: [
              { itemId: 'item-1', status: 'value-2' },
              { itemId: 'item-2', status: 'Todo' },
            ],
            takenInPendingFileNames: ['p2.json'],
          };
        } else if (bodyReadCount === 2) {
          body = {
            issues: [
              { itemId: 'item-1', status: 'value-3' },
              { itemId: 'item-2', status: 'Todo' },
            ],
            takenInPendingFileNames: ['p3.json'],
          };
        } else {
          body = {
            issues: [
              { itemId: 'item-1', status: 'newest' },
              { itemId: 'item-2', status: 'Todo' },
            ],
            takenInPendingFileNames: ['p4.json'],
          };
        }
        bodyReadCount += 1;
        return bodyBeforeWrite;
      }),
      setSingle: jest.fn(),
      withLock: jest.fn(),
      appendPendingPatch: jest.fn(),
      listPendingPatches: jest.fn(
        async () => pendingSnapshots[pendingListReadCount++],
      ),
      removePendingPatches: jest.fn(),
    };

    const result = await new ProjectIssuesCacheRepository(dependencies).readRaw(
      'race-project',
    );

    expect(result).toEqual({
      issues: [
        { itemId: 'item-1', status: 'later' },
        { itemId: 'item-2', status: 'pending' },
      ],
    });
    expect(bodyReadCount).toBeLessThanOrEqual(4);
    expect(pendingListReadCount).toBeGreaterThan(0);
  });

  test('keeps the newest body in the file-backed read after every bounded pending read attempt observes a removed file', () => {
    const cacheDirectoryPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-issues-cache-read-'),
    );
    const cachePath = path.join(cacheDirectoryPath, 'allIssues-project');
    const pendingPath = `${cachePath}.pending`;
    fs.mkdirSync(cachePath, { recursive: true });
    fs.mkdirSync(pendingPath, { recursive: true });
    const writeJson = (filePath: string, value: unknown): void => {
      fs.writeFileSync(filePath, JSON.stringify(value), 'utf8');
    };
    const pendingPayload = (itemId: string, status: string) => ({
      kind: 'issueFields',
      itemId,
      patch: { status },
    });
    const bodyPath = path.join(cachePath, 'latest.json');
    const pendingFilePath = (fileName: string): string =>
      path.join(pendingPath, fileName);
    writeJson(bodyPath, {
      issues: [
        { itemId: 'item-1', status: 'initial' },
        { itemId: 'item-2', status: 'Todo' },
      ],
    });
    writeJson(pendingFilePath('p1.json'), pendingPayload('item-1', 'old-1'));
    let bodyReadCount = 0;
    try {
      const result = readProjectCacheWithPendingPatches(cachePath, () => {
        const bodyBeforeWrite: unknown = JSON.parse(
          fs.readFileSync(bodyPath, 'utf8'),
        );
        bodyReadCount += 1;
        if (bodyReadCount === 1) {
          writeJson(bodyPath, {
            issues: [
              { itemId: 'item-1', status: 'value-1' },
              { itemId: 'item-2', status: 'Todo' },
            ],
          });
          writeJson(
            pendingFilePath('p2.json'),
            pendingPayload('item-1', 'old-2'),
          );
          fs.rmSync(pendingFilePath('p1.json'));
        } else if (bodyReadCount === 2) {
          writeJson(bodyPath, {
            issues: [
              { itemId: 'item-1', status: 'value-2' },
              { itemId: 'item-2', status: 'Todo' },
            ],
          });
          writeJson(
            pendingFilePath('p3.json'),
            pendingPayload('item-1', 'old-3'),
          );
          fs.rmSync(pendingFilePath('p2.json'));
        } else if (bodyReadCount === 3) {
          writeJson(bodyPath, {
            issues: [
              { itemId: 'item-1', status: 'value-3' },
              { itemId: 'item-2', status: 'Todo' },
            ],
            takenInPendingFileNames: ['p3.json'],
          });
          writeJson(
            pendingFilePath('p4.json'),
            pendingPayload('item-1', 'later'),
          );
          writeJson(
            pendingFilePath('p5.json'),
            pendingPayload('item-2', 'pending'),
          );
          fs.rmSync(pendingFilePath('p3.json'));
        } else {
          writeJson(bodyPath, {
            issues: [
              { itemId: 'item-1', status: 'newest' },
              { itemId: 'item-2', status: 'Todo' },
            ],
            takenInPendingFileNames: ['p4.json'],
          });
          writeJson(
            pendingFilePath('p4.json'),
            pendingPayload('item-1', 'later'),
          );
          writeJson(
            pendingFilePath('p5.json'),
            pendingPayload('item-2', 'pending'),
          );
          fs.rmSync(pendingFilePath('p4.json'));
        }
        return bodyBeforeWrite;
      });

      expect(result).toEqual({
        issues: [
          { itemId: 'item-1', status: 'later' },
          { itemId: 'item-2', status: 'pending' },
        ],
      });
      expect(bodyReadCount).toBeLessThanOrEqual(4);
    } finally {
      fs.rmSync(cacheDirectoryPath, { recursive: true, force: true });
    }
  });

  test('returns the folded body when pending files are appended before the body read', async () => {
    const pendingPatch = (status: string) => ({
      kind: 'issueFields',
      itemId: 'item-1',
      patch: { status },
    });
    const sessionInitialBody = {
      issues: [{ itemId: 'item-1', status: 'Initial' }],
    };
    const sessionFirstPendingPatch = {
      fileName: 'p.json',
      payload: pendingPatch('A'),
    };
    const sessionSecondPendingPatch = {
      fileName: 'q.json',
      payload: pendingPatch('B'),
    };
    const { cache, state } = buildRepository({
      raw: sessionInitialBody,
      pending: [sessionFirstPendingPatch],
    });
    const foldingRepository = new ProjectIssuesCacheRepository({
      getSingleFingerprint: async () => null,
      getSingle: cache.getSingle,
      setSingle: cache.setSingle,
      withLock: cache.withLock,
      appendPendingPatch: cache.appendPendingPatch,
      listPendingPatches: cache.listPendingPatches,
      removePendingPatches: cache.removePendingPatches,
    });
    let firstListing = true;
    const readerDependencies: ProjectIssuesCacheDependencies = {
      getSingleFingerprint: async () => null,
      getSingle: cache.getSingle,
      setSingle: cache.setSingle,
      withLock: cache.withLock,
      appendPendingPatch: cache.appendPendingPatch,
      listPendingPatches: async (key) => {
        const listing = await cache.listPendingPatches(key);
        if (firstListing) {
          firstListing = false;
          state.pending.push(sessionSecondPendingPatch);
          await foldingRepository.withLock('project-id', async (session) => {
            const raw = await session.readRaw();
            if (raw === null) throw new Error('expected a cache body');
            await session.writeRaw({
              ...raw,
              issues: [{ itemId: 'item-1', status: 'B' }],
            });
          });
          state.raw = {
            issues: [{ itemId: 'item-1', status: 'B' }],
          };
          state.pending = [sessionFirstPendingPatch, sessionSecondPendingPatch];
        }
        return listing;
      },
      removePendingPatches: cache.removePendingPatches,
    };

    await expect(
      new ProjectIssuesCacheRepository(readerDependencies).readRaw(
        'project-id',
      ),
    ).resolves.toEqual({
      issues: [{ itemId: 'item-1', status: 'B' }],
    });

    const cacheDirectoryPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-issues-cache-appended-'),
    );
    const cachePath = path.join(cacheDirectoryPath, 'allIssues-project-id');
    const pendingPath = `${cachePath}.pending`;
    fs.mkdirSync(cachePath, { recursive: true });
    fs.mkdirSync(pendingPath, { recursive: true });
    const writeJson = (filePath: string, value: unknown): void => {
      fs.writeFileSync(filePath, JSON.stringify(value), 'utf8');
    };
    const fileInitialBody = {
      issues: [{ itemId: 'item-1', status: 'Initial' }],
    };
    const fileFirstPendingPatch = {
      fileName: 'p.json',
      payload: pendingPatch('A'),
    };
    const fileSecondPendingPatch = {
      fileName: 'q.json',
      payload: pendingPatch('B'),
    };
    try {
      writeJson(path.join(cachePath, 'latest.json'), fileInitialBody);
      writeJson(
        path.join(pendingPath, fileFirstPendingPatch.fileName),
        fileFirstPendingPatch.payload,
      );
      let bodyRead = false;
      const result = readProjectCacheWithPendingPatches(cachePath, () => {
        if (!bodyRead) {
          bodyRead = true;
          writeJson(
            path.join(pendingPath, fileSecondPendingPatch.fileName),
            fileSecondPendingPatch.payload,
          );
          writeJson(path.join(cachePath, 'latest.json'), {
            issues: [{ itemId: 'item-1', status: 'B' }],
          });
        }
        return JSON.parse(
          fs.readFileSync(path.join(cachePath, 'latest.json'), 'utf8'),
        );
      });

      expect(result).toEqual({
        issues: [{ itemId: 'item-1', status: 'B' }],
      });
    } finally {
      fs.rmSync(cacheDirectoryPath, { recursive: true, force: true });
    }
  });

  test('does not reapply a taken pending patch in the exported file reader', () => {
    const cacheDirectoryPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-issues-cache-taken-'),
    );
    const cachePath = path.join(cacheDirectoryPath, 'allIssues-project-id');
    const pendingPath = `${cachePath}.pending`;
    fs.mkdirSync(cachePath, { recursive: true });
    fs.mkdirSync(pendingPath, { recursive: true });
    try {
      fs.writeFileSync(
        path.join(cachePath, 'latest.json'),
        JSON.stringify({
          issues: [{ itemId: 'item-1', status: 'Newer' }],
          takenInPendingFileNames: ['p.json'],
        }),
      );
      fs.writeFileSync(
        path.join(pendingPath, 'p.json'),
        JSON.stringify({
          kind: 'issueFields',
          itemId: 'item-1',
          patch: { status: 'Older' },
        }),
      );

      const result = readProjectCacheWithPendingPatches(cachePath, () =>
        JSON.parse(
          fs.readFileSync(path.join(cachePath, 'latest.json'), 'utf8'),
        ),
      );

      expect(result).toEqual({
        issues: [{ itemId: 'item-1', status: 'Newer' }],
      });
    } finally {
      fs.rmSync(cacheDirectoryPath, { recursive: true, force: true });
    }
  });

  test('does not reapply a taken pending patch in the repository read', async () => {
    const { cache, cachePath } = buildRealCache();
    const projectId = 'taken-pending-project';
    const key = `allIssues-${projectId}`;
    try {
      const pendingFileName = await cache.appendPendingPatch(key, {
        kind: 'issueFields',
        itemId: 'item-1',
        patch: { status: 'Older' },
      });
      await cache.setSingle(key, {
        issues: [{ itemId: 'item-1', status: 'Newer' }],
        takenInPendingFileNames: [pendingFileName],
      });
      const repository = new ProjectIssuesCacheRepository({
        getSingleFingerprint: async () => null,
        getSingle: cache.getSingle,
        setSingle: cache.setSingle,
        withLock: cache.withLock,
        appendPendingPatch: cache.appendPendingPatch,
        listPendingPatches: cache.listPendingPatches,
        removePendingPatches: cache.removePendingPatches,
      });

      await expect(repository.readRaw(projectId)).resolves.toEqual({
        issues: [{ itemId: 'item-1', status: 'Newer' }],
      });
    } finally {
      fs.rmSync(cachePath, { recursive: true, force: true });
    }
  });

  test('persists an issue field patch and returns without throwing when the lock is busy', async () => {
    const { repository, cache } = buildRepository({ acquired: false });
    const nextActionDate = new Date('2026-12-28T12:34:56.000Z');

    await expect(
      repository.patchIssueFields('PVT_project', 'PVTI_item', {
        status: 'In Progress',
        dependedIssueUrls: ['https://github.com/o/r/issues/1'],
        nextActionDate,
        nextActionHour: 13,
        agent: 'agent-name',
        agentOptionId: 'agent-option',
      }),
    ).resolves.toBeUndefined();

    expect(cache.appendPendingPatch).toHaveBeenCalledWith(
      'allIssues-PVT_project',
      {
        kind: 'issueFields',
        itemId: 'PVTI_item',
        patch: {
          status: 'In Progress',
          dependedIssueUrls: ['https://github.com/o/r/issues/1'],
          nextActionDate: nextActionDate.toISOString(),
          nextActionHour: 13,
          agent: 'agent-name',
          agentOptionId: 'agent-option',
        },
      },
    );
    expect(cache.setSingle).not.toHaveBeenCalled();
  });

  test('reads a pending value while the lock is busy and folds it exactly once later', async () => {
    const { repository, cache, state } = buildRepository({
      raw: { issues: [{ itemId: 'item-1', status: 'Todo' }] },
    });
    cache.withLock.mockImplementationOnce(async () => {
      throw new ProjectCacheLockBusyError('busy');
    });

    await repository.patchIssueFields('PVT_project', 'item-1', {
      status: 'Done',
    });

    expect(state.raw).toEqual({
      issues: [{ itemId: 'item-1', status: 'Todo' }],
    });
    await expect(repository.readRaw('PVT_project')).resolves.toEqual({
      issues: [{ itemId: 'item-1', status: 'Done' }],
    });

    await repository.withLock(
      'PVT_project',
      async (session: ProjectIssuesCacheSession) => {
        const raw = await session.readRaw();
        if (raw === null) throw new Error('expected a cached project');
        await session.writeRaw(raw);
      },
    );

    expect(state.raw).toEqual({
      issues: [{ itemId: 'item-1', status: 'Done' }],
    });
    expect(state.pending).toEqual([]);
    expect(cache.setSingle).toHaveBeenCalledTimes(1);
  });

  test('overlays pending field and removal operations in filename order on readRaw', async () => {
    const { repository } = buildRepository({
      raw: {
        issues: [
          { itemId: 'item-1', status: 'Todo', nextActionHour: null },
          { itemId: 'item-2', status: 'Todo', nextActionHour: null },
        ],
      },
      pending: [
        {
          fileName: '0002.json',
          payload: { kind: 'removeIssue', itemId: 'item-2' },
        },
        {
          fileName: '0001.json',
          payload: {
            kind: 'issueFields',
            itemId: 'item-1',
            patch: {
              status: 'Done',
              nextActionDate: '2026-12-28T00:00:00.000Z',
            },
          },
        },
      ],
    });

    await expect(repository.readRaw('PVT_project')).resolves.toEqual({
      issues: [
        {
          itemId: 'item-1',
          status: 'Done',
          nextActionHour: null,
          nextActionDate: '2026-12-28T00:00:00.000Z',
        },
      ],
    });
  });

  test('folds only the pending snapshot it read and preserves a patch enqueued later', async () => {
    const { repository, cache, state } = buildRepository({
      raw: { issues: [{ itemId: 'item-1', status: 'Todo' }] },
      pending: [
        {
          fileName: '0001.json',
          payload: {
            kind: 'issueFields',
            itemId: 'item-1',
            patch: { status: 'Done' },
          },
        },
      ],
    });
    cache.listPendingPatches.mockImplementationOnce(async () => {
      const snapshot = [...state.pending];
      state.pending.push({
        fileName: '0002.json',
        payload: {
          kind: 'issueFields',
          itemId: 'item-1',
          patch: { status: 'Later' },
        },
      });
      return snapshot;
    });

    await repository.patchIssueFields('PVT_project', 'item-1', {
      status: 'Done',
    });

    expect(cache.removePendingPatches).toHaveBeenCalledWith(
      'allIssues-PVT_project',
      expect.arrayContaining(['0001.json']),
    );
    expect(state.pending).toEqual([
      expect.objectContaining({ fileName: '0002.json' }),
    ]);
  });

  test('removes pending operations and writes nothing when latest.json is absent', async () => {
    const { repository, cache } = buildRepository({
      raw: null,
      pending: [
        {
          fileName: '0001.json',
          payload: { kind: 'removeIssue', itemId: 'item-1' },
        },
      ],
    });

    await repository.patchIssueFields('PVT_project', 'item-1', {
      status: 'Done',
    });

    expect(cache.removePendingPatches).toHaveBeenCalledWith(
      'allIssues-PVT_project',
      expect.arrayContaining(['0001.json']),
    );
    expect(cache.setSingle).not.toHaveBeenCalled();
  });

  test('reads an unapplied replaceIssue patch over the stored issue without writing the cache', async () => {
    const storedRaw = {
      issues: [{ itemId: 'item-1', title: 'old', status: 'Todo' }],
    };
    const { repository, state } = buildRepository({
      raw: storedRaw,
      pending: [
        {
          fileName: 'pending-0',
          payload: {
            kind: 'replaceIssue',
            itemId: 'item-1',
            issue: { itemId: 'item-1', title: 'new', status: 'Todo' },
          },
        },
        {
          fileName: 'pending-1',
          payload: {
            kind: 'replaceIssue',
            itemId: 'item-2',
            issue: { itemId: 'item-2', title: 'added', status: 'Todo' },
          },
        },
      ],
    });

    await expect(repository.readRaw('replace-read-project')).resolves.toEqual({
      issues: [
        { itemId: 'item-1', title: 'new', status: 'Todo' },
        { itemId: 'item-2', title: 'added', status: 'Todo' },
      ],
    });
    expect(state.raw).toEqual(storedRaw);
    expect(state.pending).toHaveLength(2);
  });

  test('removing an item is represented as an idempotent pending operation', async () => {
    const { repository, cache } = buildRepository({ acquired: false });

    await repository.removeIssueByItemId('PVT_project', 'item-1');

    expect(cache.appendPendingPatch).toHaveBeenCalledWith(
      'allIssues-PVT_project',
      { kind: 'removeIssue', itemId: 'item-1' },
    );
    expect(cache.setSingle).not.toHaveBeenCalled();
  });

  test('a locked full refresh removes the pending patch it read and keeps its own value', async () => {
    const { repository, state } = buildRepository({
      raw: {
        lastFetchedAt: '2026-12-28T00:00:00.000Z',
        lastFullFetchAt: '2026-12-28T00:00:00.000Z',
        project: {
          id: 'PVT_project',
          url: 'https://github.com/o/r/projects/1',
          databaseId: 1,
          name: 'Project',
          status: { fieldId: 'status', statuses: [] },
        },
        issues: [
          {
            itemId: 'item-1',
            nameWithOwner: 'o/r',
            labels: [],
            number: 1,
            title: 'Issue',
            url: 'https://github.com/o/r/issues/1',
            status: 'Preparation',
            createdAt: '2026-12-28T00:00:00.000Z',
          },
        ],
      },
      acquired: false,
    });

    await repository.patchIssueFields('PVT_project', 'item-1', {
      status: 'Awaiting Workspace',
    });

    await repository.withLock(
      'PVT_project',
      async (session: ProjectIssuesCacheSession) => {
        const raw = await session.readRaw();
        const refreshed = {
          ...raw,
          issues: [{ ...readIssues(raw)[0], status: 'Preparation' }],
        };
        await session.writeRaw(refreshed);
      },
    );

    expect(state.raw).toEqual(
      expect.objectContaining({
        issues: [
          expect.objectContaining({ itemId: 'item-1', status: 'Preparation' }),
        ],
      }),
    );
    expect(state.pending).toEqual([]);
    await expect(repository.read('PVT_project')).resolves.toEqual(
      expect.objectContaining({
        issues: [
          expect.objectContaining({ itemId: 'item-1', status: 'Preparation' }),
        ],
      }),
    );
  });

  test('a throw between the read and the write inside a locked writer keeps the pending patch and applies it once on the next fold', async () => {
    const rawBefore = {
      lastFetchedAt: '2026-12-28T00:00:00.000Z',
      lastFullFetchAt: '2026-12-28T00:00:00.000Z',
      project: {
        id: 'PVT_project',
        url: 'https://github.com/o/r/projects/1',
        databaseId: 1,
        name: 'Project',
        status: { fieldId: 'status', statuses: [] },
      },
      issues: [
        {
          itemId: 'item-1',
          nameWithOwner: 'o/r',
          labels: [],
          number: 1,
          title: 'Issue',
          url: 'https://github.com/o/r/issues/1',
          status: 'Preparation',
          createdAt: '2026-12-28T00:00:00.000Z',
        },
      ],
    };
    const { repository, state } = buildRepository({
      raw: rawBefore,
      acquired: false,
    });
    await repository.patchIssueFields('PVT_project', 'item-1', {
      status: 'Awaiting Workspace',
    });
    expect(state.pending).toHaveLength(1);

    await expect(
      repository.withLock(
        'PVT_project',
        async (session: ProjectIssuesCacheSession) => {
          await session.read();
          throw new Error('writer failed between read and write');
        },
      ),
    ).rejects.toThrow('writer failed between read and write');

    expect(state.raw).toBe(rawBefore);
    expect(state.pending).toHaveLength(1);

    await repository.withLock(
      'PVT_project',
      async (session: ProjectIssuesCacheSession) => {
        const cached = await session.read();
        if (cached === null) throw new Error('expected a cached project');
        await session.write(cached);
      },
    );

    expect(state.pending).toEqual([]);
    expect(state.raw).toEqual(
      expect.objectContaining({
        issues: [
          expect.objectContaining({
            itemId: 'item-1',
            status: 'Awaiting Workspace',
          }),
        ],
      }),
    );
  });

  test('a later pending patch survives a locked writer that read an earlier patch', async () => {
    const { repository, state } = buildRepository({
      raw: {
        lastFetchedAt: '2026-12-28T00:00:00.000Z',
        lastFullFetchAt: '2026-12-28T00:00:00.000Z',
        project: {
          id: 'PVT_project',
          url: 'https://github.com/o/r/projects/1',
          databaseId: 1,
          name: 'Project',
          status: { fieldId: 'status', statuses: [] },
        },
        issues: [
          {
            itemId: 'item-1',
            nameWithOwner: 'o/r',
            labels: [],
            number: 1,
            title: 'Issue',
            url: 'https://github.com/o/r/issues/1',
            status: 'Preparation',
            createdAt: '2026-12-28T00:00:00.000Z',
          },
        ],
      },
      pending: [
        {
          fileName: '0001.json',
          payload: {
            kind: 'issueFields',
            itemId: 'item-1',
            patch: { status: 'Awaiting Workspace' },
          },
        },
      ],
    });
    let signalWriterRead: () => void = () => undefined;
    const writerRead = new Promise<void>((resolve) => {
      signalWriterRead = resolve;
    });
    let releaseWriter: () => void = () => undefined;
    const writerRelease = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });

    const writer = repository.withLock(
      'PVT_project',
      async (session: ProjectIssuesCacheSession) => {
        const raw = await session.readRaw();
        signalWriterRead();
        await writerRelease;
        await session.writeRaw({
          ...raw,
          issues: [{ ...readIssues(raw)[0], status: 'Preparation' }],
        });
      },
    );

    await writerRead;
    state.pending.push({
      fileName: '0002.json',
      payload: {
        kind: 'issueFields',
        itemId: 'item-1',
        patch: { status: 'Done' },
      },
    });
    await expect(repository.read('PVT_project')).resolves.toEqual(
      expect.objectContaining({
        issues: [expect.objectContaining({ itemId: 'item-1', status: 'Done' })],
      }),
    );

    releaseWriter();
    await writer;

    expect(state.pending).toEqual([
      expect.objectContaining({ fileName: '0002.json' }),
    ]);
    await expect(repository.read('PVT_project')).resolves.toEqual(
      expect.objectContaining({
        issues: [expect.objectContaining({ itemId: 'item-1', status: 'Done' })],
      }),
    );
  });
});
