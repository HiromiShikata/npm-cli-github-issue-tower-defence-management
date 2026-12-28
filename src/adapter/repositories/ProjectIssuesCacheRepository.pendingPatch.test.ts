import { ProjectIssuesCacheRepository } from './ProjectIssuesCacheRepository';
import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';

type PendingProjectRepository = ProjectIssuesCacheRepository & {
  patchIssueFields(
    projectId: string,
    itemId: string,
    patch: Record<string, unknown>,
  ): Promise<void>;
};

type ProjectIssuesCacheSession = {
  readRaw(): Promise<object | null>;
  read(): Promise<unknown | null>;
  write(cached: object): Promise<void>;
};

type LockedPendingProjectRepository = PendingProjectRepository & {
  withLock<T>(
    projectId: string,
    fn: (session: ProjectIssuesCacheSession) => Promise<T>,
  ): Promise<T>;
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
  const cache = {
    getSingle: jest.fn(async () => state.raw),
    setSingle: jest.fn(async (_key: string, value: unknown) => {
      state.raw = value;
    }),
    withLock: jest.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
    tryWithLock: jest.fn(
      async (_key: string, fn: () => Promise<unknown>) =>
        options?.acquired === false
          ? { acquired: false }
          : { acquired: true, value: await fn() },
    ),
    appendPendingPatch: jest.fn(async (_key: string, payload: unknown) => {
      state.pending.push({ fileName: `pending-${state.pending.length}`, payload });
    }),
    listPendingPatches: jest.fn(async () => [...state.pending]),
    removePendingPatches: jest.fn(async (_key: string, fileNames: string[]) => {
      state.pending = state.pending.filter(
        (patch) => !fileNames.includes(patch.fileName),
      );
    }),
  } as unknown as jest.Mocked<LocalStorageCacheRepository> & {
    tryWithLock: jest.Mock;
    appendPendingPatch: jest.Mock;
    listPendingPatches: jest.Mock;
    removePendingPatches: jest.Mock;
  };
  const repository = new ProjectIssuesCacheRepository(
    cache as unknown as Pick<
      LocalStorageCacheRepository,
      'getSingle' | 'setSingle' | 'withLock'
    >,
  ) as PendingProjectRepository;
  return { repository, cache, state };
};

describe('ProjectIssuesCacheRepository pending issue operations', () => {
  test('persists an issue field patch and returns without throwing when the lock is busy', async () => {
    const { repository, cache } = buildRepository({ acquired: false });
    const nextActionDate = new Date('2026-12-28T12:34:56.000Z');

    await expect(
      repository.patchIssueFields('PVT_project', 'PVTI_item', {
        status: 'In Progress',
        dependedIssueUrls: ['https://github.com/o/r/issues/1'],
        nextActionDate,
        nextActionHour: '13',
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
          nextActionHour: '13',
          agent: 'agent-name',
          agentOptionId: 'agent-option',
        },
      },
    );
    expect(cache.setSingle).not.toHaveBeenCalled();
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
            patch: { status: 'Done', nextActionDate: '2026-12-28T00:00:00.000Z' },
          },
        },
      ],
    });

    await expect(repository.readRaw('PVT_project')).resolves.toEqual({
      issues: [{ itemId: 'item-1', status: 'Done', nextActionHour: null, nextActionDate: '2026-12-28T00:00:00.000Z' }],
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
      state.pending.push({
        fileName: '0002.json',
        payload: { kind: 'issueFields', itemId: 'item-1', patch: { status: 'Later' } },
      });
      return [state.pending[0]];
    });

    await repository.patchIssueFields('PVT_project', 'item-1', {
      status: 'Done',
    });

    expect(cache.removePendingPatches).toHaveBeenCalledWith(
      'allIssues-PVT_project',
      ['0001.json'],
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
    const lockedRepository = repository as LockedPendingProjectRepository;

    await repository.patchIssueFields('PVT_project', 'item-1', {
      status: 'Awaiting Workspace',
    });

    await lockedRepository.withLock(
      'PVT_project',
      async (session: ProjectIssuesCacheSession) => {
        const raw = await session.readRaw();
        const refreshed = {
          ...(raw as Record<string, unknown>),
          issues: [
            {
              ...(
                (raw as Record<string, unknown>).issues as Array<{
                  itemId: string;
                  [key: string]: unknown;
                }>
              )[0],
              status: 'Preparation',
            },
          ],
        };
        await session.write(refreshed);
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
    const lockedRepository = repository as LockedPendingProjectRepository;
    let signalWriterRead: () => void = () => undefined;
    const writerRead = new Promise<void>((resolve) => {
      signalWriterRead = resolve;
    });
    let releaseWriter: () => void = () => undefined;
    const writerRelease = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });

    const writer = lockedRepository.withLock(
      'PVT_project',
      async (session: ProjectIssuesCacheSession) => {
        const raw = await session.readRaw();
        signalWriterRead();
        await writerRelease;
        await session.write({
          ...(raw as Record<string, unknown>),
          issues: [
            {
              ...(
                (raw as Record<string, unknown>).issues as Array<{
                  itemId: string;
                  [key: string]: unknown;
                }>
              )[0],
              status: 'Preparation',
            },
          ],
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
