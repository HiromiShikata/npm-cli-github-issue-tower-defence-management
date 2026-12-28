import { LocalStorageCacheRepository, Sleep } from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';

type LockRepositoryContract = LocalStorageCacheRepository & {
  tryWithLock<T>(
    key: string,
    fn: () => Promise<T>,
  ): Promise<{ acquired: false } | { acquired: true; value: T }>;
};

const buildRepository = () => {
  const files = new Map<string, string>();
  const mtimes = new Map<string, number>();
  const localStorageRepository = {
    listFiles: jest.fn((path: string) =>
      [...files.keys()]
        .filter((filePath) => filePath.startsWith(`${path}/`))
        .map((filePath) => filePath.slice(path.length + 1)),
    ),
    read: jest.fn((path: string) => files.get(path) ?? null),
    readOrNull: jest.fn((path: string) => files.get(path) ?? null),
    write: jest.fn((path: string, value: string) => files.set(path, value)),
    rename: jest.fn(),
    mkdir: jest.fn(),
    remove: jest.fn((path: string) => files.delete(path)),
    tryCreateExclusive: jest.fn((path: string) => {
      if (files.has(path)) return false;
      files.set(path, '');
      return true;
    }),
    tryHardLinkExclusive: jest.fn((sourcePath: string, targetPath: string) => {
      if (files.has(targetPath)) return false;
      files.set(targetPath, files.get(sourcePath) ?? '');
      return true;
    }),
    statMtimeMs: jest.fn((path: string) => mtimes.get(path) ?? null),
    isProcessAlive: jest.fn((pid: number) => pid === process.pid),
    readProcessStartTime: jest.fn(() => 'start-time'),
  } as unknown as jest.Mocked<LocalStorageRepository> & {
    tryHardLinkExclusive: jest.Mock;
    isProcessAlive: jest.Mock;
    readProcessStartTime: jest.Mock;
  };
  const repository = new LocalStorageCacheRepository(
    localStorageRepository,
    './tmp/cache',
  ) as LockRepositoryContract;
  return { repository, localStorageRepository, files, mtimes };
};

describe('LocalStorageCacheRepository lock records and takeover', () => {
  test('writes the complete JSON lock record atomically with a hard link', async () => {
    const { repository, localStorageRepository, files } = buildRepository();

    const result = await repository.withLock('project-key', async () => 'done');

    expect(result).toBe('done');
    expect(localStorageRepository.tryHardLinkExclusive).toHaveBeenCalled();
    const lockPath = './tmp/cache/project-key/.write.lock';
    const lockWrites = localStorageRepository.write.mock.calls.filter(
      ([path]) => path !== lockPath,
    );
    const record = JSON.parse(lockWrites[0][1] as string) as Record<
      string,
      unknown
    >;
    expect(record).toEqual(
      expect.objectContaining({
        token: expect.any(String),
        pid: process.pid,
        processStartTime: 'start-time',
        commandName: expect.any(String),
        acquiredAt: expect.any(String),
      }),
    );
    expect(files.has(lockPath)).toBe(false);
  });

  test('takes over a dead structured holder immediately', async () => {
    const { repository, localStorageRepository, files, mtimes } =
      buildRepository();
    const lockPath = './tmp/cache/dead-key/.write.lock';
    files.set(
      lockPath,
      JSON.stringify({
        token: 'dead-token',
        pid: 987654,
        processStartTime: 'old-start',
        commandName: 'dead-command',
        acquiredAt: '2024-01-01T00:00:00.000Z',
      }),
    );
    mtimes.set(lockPath, Date.now());
    localStorageRepository.isProcessAlive.mockReturnValue(false);

    const result = await repository.tryWithLock('dead-key', async () => 'ran');

    expect(result).toEqual({ acquired: true, value: 'ran' });
    expect(localStorageRepository.statMtimeMs).not.toHaveBeenCalled();
  });

  test('does not take over a live holder before the stale timeout', async () => {
    const { repository, localStorageRepository, files, mtimes } =
      buildRepository();
    const lockPath = './tmp/cache/live-key/.write.lock';
    files.set(
      lockPath,
      JSON.stringify({
        token: 'live-token',
        pid: process.pid,
        processStartTime: 'start-time',
        commandName: 'live-command',
        acquiredAt: '2024-01-01T00:00:00.000Z',
      }),
    );
    mtimes.set(lockPath, Date.now());
    const result = await repository.tryWithLock('live-key', async () => 'never');

    expect(result).toEqual({ acquired: false });
  });

  test('treats a reused pid as dead even when the pid is alive', async () => {
    const { repository, localStorageRepository, files } = buildRepository();
    const lockPath = './tmp/cache/reused-key/.write.lock';
    files.set(
      lockPath,
      JSON.stringify({
        token: 'reused-token',
        pid: process.pid,
        processStartTime: 'different-start',
        commandName: 'old-command',
        acquiredAt: '2024-01-01T00:00:00.000Z',
      }),
    );

    const result = await repository.tryWithLock('reused-key', async () => 'ran');

    expect(result).toEqual({ acquired: true, value: 'ran' });
    expect(localStorageRepository.readProcessStartTime).toHaveBeenCalledWith(
      process.pid,
    );
  });

  test.each([
    { name: 'bare UUID', content: 'legacy-token' },
    { name: 'empty content', content: '' },
    { name: 'garbage', content: 'not-json' },
  ])('uses the mtime rule for $name lock content', async ({ content }) => {
    const { repository, files, mtimes } = buildRepository();
    const lockPath = './tmp/cache/legacy-key/.write.lock';
    files.set(lockPath, content);
    mtimes.set(lockPath, 1_000_000);
    const result = await repository.tryWithLock('legacy-key', async () => 'ran');

    expect(result).toEqual({ acquired: true, value: 'ran' });
  });

  test('reports holder diagnostics when acquisition times out', async () => {
    const { repository, localStorageRepository, files } = buildRepository();
    const lockPath = './tmp/cache/stuck-key/.write.lock';
    files.set(
      lockPath,
      JSON.stringify({
        token: 'holder-token',
        pid: 4242,
        processStartTime: 'holder-start',
        commandName: 'tdpm',
        acquiredAt: '2024-01-01T00:00:00.000Z',
      }),
    );
    localStorageRepository.isProcessAlive.mockReturnValue(true);
    const sleep: Sleep = jest.fn(async () => undefined);
    let nowValue = 1_000_000;
    const now = jest.fn(() => {
      const value = nowValue;
      nowValue += 30_001;
      return value;
    });

    await expect(
      repository.withLock('stuck-key', async () => 'never', sleep, now),
    ).rejects.toThrow(
      /Timed out waiting for project cache lock: stuck-key; holder pid=4242 command=tdpm held=/,
    );
  });

  test('does not remove a dead lock after another waiter owns the takeover marker', async () => {
    const { repository, localStorageRepository, files } = buildRepository();
    const lockPath = './tmp/cache/marker-key/.write.lock';
    files.set(lockPath, 'legacy-token');
    files.set(`${lockPath}.takeover`, 'other-marker');
    localStorageRepository.isProcessAlive.mockReturnValue(false);

    const result = await repository.tryWithLock('marker-key', async () => 'no');

    expect(result).toEqual({ acquired: false });
    expect(files.get(lockPath)).toBe('legacy-token');
  });
});
