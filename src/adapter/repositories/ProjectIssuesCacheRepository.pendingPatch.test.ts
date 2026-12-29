import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import {
  ProjectIssuesCacheRepository,
  ProjectIssuesCacheSession,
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
