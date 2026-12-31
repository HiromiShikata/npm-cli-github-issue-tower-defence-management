import fs from 'node:fs';
import * as http from 'node:http';
import { mock } from 'jest-mock-extended';
import type { Project } from '../../../domain/entities/Project';
import type { ConsoleSyncService } from './consoleSyncDelivery';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import { withInMemoryPendingPatches } from '../../repositories/projectIssuesCacheTestHelper';
type FoldOutcome =
  { status: 'folded'; appliedFileNames: string[] } | { status: 'lock-busy' };
import { startConsoleStatusWatch } from './consoleStatusWatch';
import { startWebServer, stopWebServer } from './webServer';

jest.mock('../../repositories/LocalStorageCacheRepository', () => ({
  ...jest.requireActual<
    typeof import('../../repositories/LocalStorageCacheRepository')
  >('../../repositories/LocalStorageCacheRepository'),
  LocalStorageCacheRepository: jest.fn(),
}));

jest.mock('./consoleStatusWatch', () => {
  const actual = jest.requireActual<typeof import('./consoleStatusWatch')>(
    './consoleStatusWatch',
  );
  return {
    ...actual,
    startConsoleStatusWatch: jest.fn(actual.startConsoleStatusWatch),
  };
});

const project: Project = {
  id: 'project-id',
  url: 'https://github.com/users/acme/projects/1',
  databaseId: 1,
  name: 'Acme',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      { id: 'todo', name: 'Todo by human', color: 'GRAY', description: '' },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};
const key = `allIssues-${project.id}`;
const issueUrl = 'https://github.com/acme/repo/issues/1';

describe('production web server project cache wiring', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    jest.spyOn(http.Server.prototype, 'listen').mockImplementation(function (
      this: http.Server,
      ...args: unknown[]
    ) {
      const callback = args.find(
        (argument): argument is () => void => typeof argument === 'function',
      );
      callback?.();
      return this;
    });
    jest.mocked(startConsoleStatusWatch).mockClear();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.mocked(LocalStorageCacheRepository).mockReset();
  });

  const setup = async (recoverPending = false) => {
    const files = new Map<string, string>();
    let inode = 0;
    const storage = Object.assign(mock<LocalStorageCacheRepository>(), {
      getSingleFingerprint: jest.fn<
        Promise<{
          inode: number;
          size: number;
          mtimeNs: bigint;
          ctimeNs: bigint;
        } | null>,
        [string]
      >(),
    });
    storage.getSingle.mockImplementation(async (cacheKey) => {
      const json = files.get(cacheKey);
      const parsed: unknown = json === undefined ? null : JSON.parse(json);
      return parsed;
    });
    storage.setSingle.mockImplementation(async (cacheKey, value) => {
      files.set(cacheKey, JSON.stringify(value));
      inode += 1;
    });
    storage.withLock.mockImplementation(async (_key, fn) => fn());
    storage.getSingleFingerprint.mockImplementation(async (cacheKey) => {
      const json = files.get(cacheKey);
      return json === undefined
        ? null
        : {
            inode,
            size: Buffer.byteLength(json),
            mtimeNs: 1n,
            ctimeNs: 1n,
          };
    });
    const pending = withInMemoryPendingPatches(storage);
    storage.appendPendingPatch.mockImplementation(pending.appendPendingPatch);
    storage.listPendingPatches.mockImplementation(pending.listPendingPatches);
    storage.removePendingPatches.mockImplementation(
      pending.removePendingPatches,
    );
    jest.mocked(LocalStorageCacheRepository).mockImplementation(() => storage);
    await storage.setSingle(key, {
      lastFetchedAt: '2026-01-01T00:00:00Z',
      lastFullFetchAt: '2026-01-01T00:00:00Z',
      project,
      issues: [
        {
          itemId: 'item-1',
          nameWithOwner: 'acme/repo',
          number: 1,
          title: 'Issue',
          url: issueUrl,
          status: 'Todo by human',
          labels: [],
          createdAt: '2026-01-01T00:00:00Z',
          isClosed: false,
        },
      ],
      storyIssueUrlByOptionName: {},
      storyOptions: [],
      itemUpdatedAtByItemId: {},
    });
    if (recoverPending)
      await storage.appendPendingPatch(key, {
        kind: 'issueFields',
        itemId: 'item-1',
        patch: { status: 'Awaiting Owner' },
      });
    storage.setSingle.mockClear();
    const runFold = jest.fn(
      async (options: {
        cachePath: string;
        key: string;
      }): Promise<FoldOutcome> => {
        const folder = new ProjectIssuesCacheRepository(storage);
        return folder.withLock(project.id, async (session) => {
          const patches = (await storage.listPendingPatches(options.key)) ?? [];
          const raw = await session.readRaw();
          if (raw === null) throw new Error('expected base project cache');
          if (patches.length > 0) await session.writeRaw(raw);
          return {
            status: 'folded',
            appliedFileNames: patches.map(({ fileName }) => fileName),
          };
        });
      },
    );
    const statusWatchFetch = jest.fn(async (input: string | URL | Request) =>
      (input instanceof Request ? input.url : input.toString()).includes(
        '/fields?',
      )
        ? new Response(JSON.stringify([{ id: 42, node_id: 'status-field' }]))
        : new Response(null, { status: 304 }),
    );
    const consoleSyncService = mock<ConsoleSyncService>();
    consoleSyncService.flush.mockResolvedValue();
    const serverOptions: Parameters<typeof startWebServer>[0] & {
      projectCacheFoldRunner: typeof runFold;
    } = {
      accessToken: 'fixture-token',
      port: 0,
      uiDistDir: process.cwd(),
      consoleDataOutputDir: process.cwd(),
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['acme'],
      resolveProject: async () => ({ pjcode: 'acme', project }),
      isPjcodeConfigured: (pjcode) => pjcode === 'acme',
      resolveGithubToken: () => 'fixture-token',
      hasOpenListStream: () => true,
      projectCacheFoldRunner: runFold,
      statusWatchFetch,
      consoleSyncService,
    };
    const server = await startWebServer(serverOptions);
    const watchDeps = jest.mocked(startConsoleStatusWatch).mock.calls[0]?.[0];
    if (watchDeps === undefined)
      throw new Error('expected production status watcher');
    return { server, storage, runFold, statusWatchFetch, watchDeps };
  };

  it('folds two deferred Status changes for one project exactly once without an injected cache repository', async () => {
    const { server, storage, runFold, watchDeps } = await setup();
    try {
      storage.getSingle.mockClear();
      await watchDeps.applyStatus('acme', issueUrl, 'Awaiting Owner');
      expect(storage.getSingle.mock.calls.length).toBeLessThanOrEqual(1);
      expect(storage.setSingle).not.toHaveBeenCalled();
      await watchDeps.applyStatus('acme', issueUrl, 'Todo by human');
      expect(await storage.listPendingPatches(key)).toHaveLength(2);
      expect(storage.setSingle).not.toHaveBeenCalled();
      expect(runFold).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(10_000);

      expect(runFold).toHaveBeenCalledTimes(1);
      expect(storage.setSingle).toHaveBeenCalledTimes(1);
      expect((await storage.listPendingPatches(key)) ?? []).toEqual([]);
      expect(await storage.getSingle(key)).toHaveProperty(
        'issues.0.status',
        'Todo by human',
      );
    } finally {
      await stopWebServer(server);
    }
  });

  it('flushes the board pending fold before server shutdown resolves', async () => {
    const { server, storage, runFold, watchDeps } = await setup();
    await watchDeps.applyStatus('acme', issueUrl, 'Awaiting Owner');
    await stopWebServer(server);
    expect(runFold).toHaveBeenCalledTimes(1);
    expect(await storage.getSingle(key)).toHaveProperty(
      'issues.0.status',
      'Awaiting Owner',
    );
    expect((await storage.listPendingPatches(key)) ?? []).toEqual([]);
  });

  it('recovers leftover patches from a prior process on server start', async () => {
    const { server, storage, runFold } = await setup(true);
    try {
      await jest.advanceTimersByTimeAsync(10_000);
      expect(runFold).toHaveBeenCalledTimes(1);
      expect(await storage.getSingle(key)).toHaveProperty(
        'issues.0.status',
        'Awaiting Owner',
      );
      expect((await storage.listPendingPatches(key)) ?? []).toEqual([]);
    } finally {
      await stopWebServer(server);
    }
  });

  it('performs zero full cache reads on an idle watcher tick after warming the production cache', async () => {
    const { server, storage, runFold, statusWatchFetch } = await setup();
    try {
      await jest.advanceTimersByTimeAsync(3_000);
      expect(statusWatchFetch).toHaveBeenCalledTimes(2);
      expect(storage.getSingle).toHaveBeenCalled();
      storage.getSingle.mockClear();
      statusWatchFetch.mockClear();

      await jest.advanceTimersByTimeAsync(3_000);

      expect(statusWatchFetch).toHaveBeenCalledTimes(1);
      expect(storage.getSingle).toHaveBeenCalledTimes(0);
      expect(storage.setSingle).not.toHaveBeenCalled();
      expect(runFold).not.toHaveBeenCalled();
      expect((await storage.listPendingPatches(key)) ?? []).toEqual([]);
    } finally {
      await stopWebServer(server);
    }
  });
});
