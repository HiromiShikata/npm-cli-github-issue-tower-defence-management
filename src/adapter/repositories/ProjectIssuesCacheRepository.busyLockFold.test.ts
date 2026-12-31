import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalStorageRepository } from './LocalStorageRepository';
import {
  LocalStorageCacheRepository,
  ProjectCacheLockBusyError,
} from './LocalStorageCacheRepository';
import { ProjectIssuesCacheRepository } from './ProjectIssuesCacheRepository';
type FoldOutcome =
  { status: 'folded'; appliedFileNames: string[] } | { status: 'lock-busy' };
const RepositoryConstructor: new (
  storage: ConstructorParameters<typeof ProjectIssuesCacheRepository>[0],
  options?: {
    runFold: (key: string) => Promise<FoldOutcome>;
    retryDelayMs?: number;
  },
) => ProjectIssuesCacheRepository = ProjectIssuesCacheRepository;

describe('immediate project cache writes while another holder owns the lock', () => {
  let cachePath: string;

  beforeEach(() => {
    cachePath = fs.mkdtempSync(path.join(os.tmpdir(), 'busy-lock-fold-'));
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    fs.rmSync(cachePath, { recursive: true, force: true });
  });

  it('appends an immediate change under a busy lock and folds it after the delay without a later write', async () => {
    const projectId = 'project';
    const key = `allIssues-${projectId}`;
    const holder = new LocalStorageCacheRepository(
      new LocalStorageRepository(),
      cachePath,
    );
    const storage = new LocalStorageCacheRepository(
      new LocalStorageRepository(),
      cachePath,
    );
    const before = { issues: [{ itemId: 'item-1', status: 'Todo' }] };
    const after = { issues: [{ itemId: 'item-1', status: 'Done' }] };
    await storage.setSingle(key, before);
    const runFold = jest.fn(async (): Promise<FoldOutcome> => {
      const folder = new ProjectIssuesCacheRepository(storage);
      return folder.withLock(projectId, async (session) => {
        const pending = (await storage.listPendingPatches(key)) ?? [];
        const raw = await session.readRaw();
        if (raw === null) throw new Error('expected base project cache');
        await session.writeRaw(raw);
        return {
          status: 'folded',
          appliedFileNames: pending.map(({ fileName }) => fileName),
        };
      });
    });
    const repository = new RepositoryConstructor(storage, {
      runFold,
      retryDelayMs: 10_000,
    });

    await holder.withLock(key, async () => {
      await expect(
        storage.withLock(key, async () => undefined, undefined, undefined, 0),
      ).rejects.toBeInstanceOf(ProjectCacheLockBusyError);
      await repository.patchIssueFields(projectId, 'item-1', {
        status: 'Done',
      });
      expect(await storage.listPendingPatches(key)).toEqual([
        expect.objectContaining({
          payload: {
            kind: 'issueFields',
            itemId: 'item-1',
            patch: { status: 'Done' },
          },
        }),
      ]);
      expect(await storage.getSingle(key)).toEqual(before);
    });

    await jest.advanceTimersByTimeAsync(9_999);
    expect(await storage.getSingle(key)).toEqual(before);
    expect(runFold).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(await storage.getSingle(key)).toEqual(after);
    expect(runFold).toHaveBeenCalledTimes(1);
    expect((await storage.listPendingPatches(key)) ?? []).toEqual([]);
  });
});
