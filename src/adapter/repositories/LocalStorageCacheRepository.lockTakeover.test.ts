import {
  LocalStorageCacheRepository,
  ProjectCacheLockBusyError,
  PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS,
  Sleep,
} from './LocalStorageCacheRepository';

const buildRepository = () => {
  const files = new Map<string, string>();
  const mtimes = new Map<string, number>();
  const localStorageRepository: any = {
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
    tryCreateExclusive: jest.fn<boolean, [path: string, content?: string]>(
      (path: string, content = '') => {
        if (files.has(path)) return false;
        files.set(path, content);
        return true;
      },
    ),
    statMtimeMs: jest.fn((path: string) => mtimes.get(path) ?? null),
    statFingerprint: jest.fn(() => null),
    readAsync: jest.fn(async (path: string) =>
      localStorageRepository.read(path),
    ),
    readOrNullAsync: jest.fn(async (path: string) =>
      localStorageRepository.readOrNull(path),
    ),
    writeAsync: jest.fn(async (path: string, value: string) => {
      localStorageRepository.write(path, value);
    }),
    renameAsync: jest.fn(async (oldPath: string, newPath: string) => {
      localStorageRepository.rename(oldPath, newPath);
    }),
    listFilesAsync: jest.fn(async (path: string) =>
      localStorageRepository.listFiles(path),
    ),
    mkdirAsync: jest.fn(async (path: string) => {
      localStorageRepository.mkdir(path);
    }),
    removeAsync: jest.fn(async (path: string) => {
      localStorageRepository.remove(path);
    }),
    tryCreateExclusiveAsync: jest.fn(async (path: string, content?: string) =>
      localStorageRepository.tryCreateExclusive(path, content),
    ),
    statMtimeMsAsync: jest.fn(async (path: string) =>
      localStorageRepository.statMtimeMs(path),
    ),
    statFingerprintAsync: jest.fn(async (path: string) =>
      localStorageRepository.statFingerprint(path),
    ),
    isProcessAlive: jest.fn((pid: number) => pid === process.pid),
    readProcessStartTime: jest.fn(() => 'start-time'),
  };
  const repository = new LocalStorageCacheRepository(
    localStorageRepository,
    './tmp/cache',
  );
  return { repository, localStorageRepository, files, mtimes };
};

const tryWithLock = async <T>(
  repository: LocalStorageCacheRepository,
  key: string,
  fn: () => Promise<T>,
): Promise<{ acquired: false } | { acquired: true; value: T }> => {
  try {
    const value = await repository.withLock(key, fn, undefined, undefined, 0);
    return { acquired: true, value };
  } catch (error) {
    if (!(error instanceof ProjectCacheLockBusyError)) throw error;
    return { acquired: false };
  }
};

describe('LocalStorageCacheRepository lock records and takeover', () => {
  test('writes the complete JSON lock record atomically with a hard link', async () => {
    const { repository, localStorageRepository, files } = buildRepository();

    const result = await repository.withLock('project-key', async () => 'done');

    expect(result).toBe('done');
    expect(localStorageRepository.tryCreateExclusive).toHaveBeenCalled();
    const lockPath = './tmp/cache/project-key/.write.lock';
    const lockCalls = localStorageRepository.tryCreateExclusive.mock.calls;
    const lockContent = lockCalls[0]?.[1] ?? '';
    const record: unknown = JSON.parse(lockContent);
    expect(record).toMatchObject({
      pid: process.pid,
      processStartTime: 'start-time',
    });
    expect(record).toHaveProperty('token', expect.any(String));
    expect(record).toHaveProperty('commandName', expect.any(String));
    expect(record).toHaveProperty('acquiredAt', expect.any(String));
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

    const result = await tryWithLock(repository, 'dead-key', async () => 'ran');

    expect(result).toEqual({ acquired: true, value: 'ran' });
    expect(localStorageRepository.statMtimeMs).not.toHaveBeenCalled();
  });

  test('does not take over a live holder before the stale timeout', async () => {
    const { repository, files, mtimes } = buildRepository();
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
    const result = await tryWithLock(
      repository,
      'live-key',
      async () => 'never',
    );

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

    const result = await tryWithLock(
      repository,
      'reused-key',
      async () => 'ran',
    );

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
    const result = await tryWithLock(
      repository,
      'legacy-key',
      async () => 'ran',
    );

    expect(result).toEqual({ acquired: true, value: 'ran' });
  });

  test('does not take over a young legacy lock when its holder is dead', async () => {
    const { repository, localStorageRepository, files, mtimes } =
      buildRepository();
    const lockPath = './tmp/cache/legacy-key/.write.lock';
    const legacyContent = '123e4567-e89b-12d3-a456-426614174000';
    files.set(lockPath, legacyContent);
    mtimes.set(
      lockPath,
      Date.now() - PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS + 1_000,
    );
    localStorageRepository.isProcessAlive.mockReturnValue(false);

    const result = await tryWithLock(
      repository,
      'legacy-key',
      async () => 'ran',
    );

    expect(result).toEqual({ acquired: false });
    expect(files.get(lockPath)).toBe(legacyContent);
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
    localStorageRepository.readProcessStartTime.mockReturnValue('holder-start');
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

    const result = await tryWithLock(
      repository,
      'marker-key',
      async () => 'no',
    );

    expect(result).toEqual({ acquired: false });
    expect(files.get(lockPath)).toBe('legacy-token');
  });

  test('takes over a dead holder at once when the takeover marker was left by a process that died while holding it', async () => {
    const { repository, localStorageRepository, files } = buildRepository();
    const lockPath = './tmp/cache/marker-dead-key/.write.lock';
    const markerPath = `${lockPath}.takeover`;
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
    files.set(
      markerPath,
      JSON.stringify({
        token: 'dead-marker',
        pid: 987655,
        processStartTime: 'old-start',
        acquiredAt: '2024-01-01T00:00:00.000Z',
      }),
    );
    localStorageRepository.isProcessAlive.mockImplementation(
      (pid: number) => pid === process.pid,
    );

    const result = await tryWithLock(
      repository,
      'marker-dead-key',
      async () => 'ran',
    );

    expect(result).toEqual({ acquired: true, value: 'ran' });
    expect(files.has(markerPath)).toBe(false);
  });

  test('does not take over a dead holder while a live process still owns the takeover marker', async () => {
    const { repository, localStorageRepository, files } = buildRepository();
    const lockPath = './tmp/cache/live-marker-key/.write.lock';
    const markerPath = `${lockPath}.takeover`;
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
    files.set(
      markerPath,
      JSON.stringify({
        token: 'live-marker',
        pid: process.pid,
        processStartTime: 'start-time',
        acquiredAt: '2024-01-01T00:00:00.000Z',
      }),
    );
    localStorageRepository.isProcessAlive.mockImplementation(
      (pid: number) => pid === process.pid,
    );

    const result = await tryWithLock(
      repository,
      'live-marker-key',
      async () => 'never',
    );

    expect(result).toEqual({ acquired: false });
    expect(files.has(markerPath)).toBe(true);
  });

  test('leaves a dead takeover marker to the live process that is already replacing it', async () => {
    const { repository, localStorageRepository, files } = buildRepository();
    const lockPath = './tmp/cache/marker-race-key/.write.lock';
    const markerPath = `${lockPath}.takeover`;
    const deadRecord = (token: string, pid: number) =>
      JSON.stringify({ token, pid, processStartTime: 'old-start' });
    files.set(lockPath, deadRecord('dead-token', 987654));
    files.set(markerPath, deadRecord('dead-marker', 987655));
    files.set(
      `${markerPath}.takeover`,
      JSON.stringify({
        token: 'replacing-marker',
        pid: process.pid,
        processStartTime: 'start-time',
      }),
    );
    localStorageRepository.isProcessAlive.mockImplementation(
      (pid: number) => pid === process.pid,
    );

    const result = await tryWithLock(
      repository,
      'marker-race-key',
      async () => 'never',
    );

    expect(result).toEqual({ acquired: false });
    expect(files.get(markerPath)).toBe(deadRecord('dead-marker', 987655));
    expect(files.get(lockPath)).toBe(deadRecord('dead-token', 987654));
  });
});
