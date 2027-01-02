import {
  LocalStorageCacheRepository,
  PROJECT_CACHE_LOCK_ACQUIRE_TIMEOUT_MS,
  PROJECT_CACHE_LOCK_RETRY_DELAY_MS,
  PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS,
  Sleep,
} from './LocalStorageCacheRepository';
import { localStorageCacheBaseDirectory } from './localStorageCacheDirectory';
import { LocalStorageRepository } from './LocalStorageRepository';

const realMessageChannel = globalThis.MessageChannel;

describe('LocalStorageCacheRepository', () => {
  let localStorageRepository: jest.Mocked<LocalStorageRepository>;
  let repository: LocalStorageCacheRepository;
  let now: Date;

  beforeEach(() => {
    now = new Date('2024-01-01T00:00:00.000Z');
    jest.useFakeTimers();
    jest.setSystemTime(now);

    localStorageRepository = {
      statFingerprint: jest.fn((_path: string) => null),
      listFiles: jest.fn(),
      read: jest.fn(),
      write: jest.fn(),
      rename: jest.fn(),
      mkdir: jest.fn(),
      remove: jest.fn(),
      tryCreateExclusive: jest.fn(),
      statMtimeMs: jest.fn(),
      readOrNull: jest.fn(),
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
      isProcessAlive: jest.fn((_pid: number) => true),
      readProcessStartTime: jest.fn((_pid: number): string | null => null),
    } as any;
    repository = new LocalStorageCacheRepository(
      localStorageRepository,
      './tmp/cache',
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('defaults its base to the shared cache directory, so a process started in any working directory reads what the others cached', () => {
    const defaulted = new LocalStorageCacheRepository(localStorageRepository);

    expect(defaulted.cachePath).toBe(localStorageCacheBaseDirectory());
  });

  test('keeps the lock timeout and retry constants unchanged', () => {
    expect(PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS).toBe(30_000);
    expect(PROJECT_CACHE_LOCK_ACQUIRE_TIMEOUT_MS).toBe(30_000);
    expect(PROJECT_CACHE_LOCK_RETRY_DELAY_MS).toBe(50);
  });

  describe('getLatest', () => {
    type GetLatestParams = Parameters<LocalStorageCacheRepository['getLatest']>;
    type GetLatestReturn = ReturnType<LocalStorageCacheRepository['getLatest']>;

    interface TestCase {
      name: string;
      key: GetLatestParams[0];
      files: string[];
      fileContent: string | null;
      expected: Awaited<GetLatestReturn>;
    }

    const testCases: TestCase[] = [
      {
        name: 'returns null when no files exist',
        key: 'test-key',
        files: [],
        fileContent: null,
        expected: null,
      },
      {
        name: 'returns null when file content is empty',
        key: 'test-key',
        files: ['2024-01-01T00:00:00.000Z'],
        fileContent: null,
        expected: null,
      },
      {
        name: 'returns null when content is invalid JSON',
        key: 'test-key',
        files: ['2024-01-01T00:00:00.000Z'],
        fileContent: 'invalid-json',
        expected: null,
      },
      {
        name: 'returns value when valid JSON exists',
        key: 'test-key',
        files: ['2024-01-01T00:00:00.000Z'],
        fileContent: '{"test": "value"}',
        expected: {
          value: { test: 'value' },
          timestamp: new Date('2024-01-01T00:00:00.000Z'),
        },
      },
      {
        name: 'ignores in-progress temp files and reads the latest committed file',
        key: 'test-key',
        files: [
          '2024-01-01T00:00:00.000Z.json',
          '2024-01-01T00:00:01.000Z.json.1234.abc.tmp',
        ],
        fileContent: '{"test": "value"}',
        expected: {
          value: { test: 'value' },
          timestamp: new Date('2024-01-01T00:00:00.000Z'),
        },
      },
    ];

    test.each(testCases)(
      '$name',
      async ({ key, files, fileContent, expected }) => {
        localStorageRepository.listFiles.mockReturnValue(files);
        localStorageRepository.read.mockReturnValue(fileContent);

        const result = await repository.getLatest(key);

        expect(result).toEqual(expected);
      },
    );
  });

  describe('set', () => {
    type SetParams = Parameters<LocalStorageCacheRepository['set']>;

    interface TestCase {
      name: string;
      key: SetParams[0];
      value: SetParams[1];
      expectedDirPath: string;
      expectedFilePath: string;
      expectedContent: string;
    }

    const testCases: TestCase[] = [
      {
        name: 'stores string value',
        key: 'test-key',
        value: 'test-value',
        expectedDirPath: './tmp/cache/test-key',
        expectedFilePath: './tmp/cache/test-key/2024-01-01T00:00:00.000Z.json',
        expectedContent: '"test-value"',
      },
      {
        name: 'stores object value',
        key: 'test-key',
        value: { test: 'value' },
        expectedDirPath: './tmp/cache/test-key',
        expectedFilePath: './tmp/cache/test-key/2024-01-01T00:00:00.000Z.json',
        expectedContent: '{"test":"value"}',
      },
      {
        name: 'stores array value',
        key: 'test-key',
        value: [1, 2, 3],
        expectedDirPath: './tmp/cache/test-key',
        expectedFilePath: './tmp/cache/test-key/2024-01-01T00:00:00.000Z.json',
        expectedContent: '[1,2,3]',
      },
    ];

    test.each(testCases)(
      '$name',
      async ({
        key,
        value,
        expectedDirPath,
        expectedFilePath,
        expectedContent,
      }) => {
        await repository.set(key, value);

        expect(localStorageRepository.mkdir).toHaveBeenCalledWith(
          expectedDirPath,
        );
        const writeArgs = localStorageRepository.write.mock.calls[0];
        const writtenPath = writeArgs[0];
        expect(writtenPath.startsWith(`${expectedFilePath}.`)).toBe(true);
        expect(writtenPath.endsWith('.tmp')).toBe(true);
        expect(writeArgs[1]).toBe(expectedContent);
        expect(localStorageRepository.rename).toHaveBeenCalledWith(
          writtenPath,
          expectedFilePath,
        );
      },
    );

    test('writes to the temp file before renaming it into place', async () => {
      const callOrder: string[] = [];
      localStorageRepository.write.mockImplementation(() => {
        callOrder.push('write');
      });
      localStorageRepository.rename.mockImplementation(() => {
        callOrder.push('rename');
      });

      await repository.set('ordering-key', { ordered: true });

      expect(callOrder).toEqual(['write', 'rename']);
    });
  });

  describe('getSingle', () => {
    test('returns null when latest.json does not exist', async () => {
      const error = Object.assign(new Error('latest.json is missing'), {
        code: 'ENOENT',
      });
      localStorageRepository.read.mockImplementation(() => {
        throw error;
      });

      const result = await repository.getSingle('test-key');

      expect(result).toBeNull();
      expect(localStorageRepository.read).toHaveBeenCalledWith(
        './tmp/cache/test-key/latest.json',
      );
    });

    test('rethrows a read error other than a missing file', async () => {
      const error = Object.assign(new Error('permission denied'), {
        code: 'EACCES',
      });
      localStorageRepository.read.mockImplementation(() => {
        throw error;
      });

      await expect(repository.getSingle('test-key')).rejects.toBe(error);
    });

    test('returns null when the file content is empty', async () => {
      localStorageRepository.listFiles.mockReturnValue(['latest.json']);
      localStorageRepository.read.mockReturnValue(null);

      const result = await repository.getSingle('test-key');

      expect(result).toBeNull();
    });

    test('returns null when the file content is invalid JSON', async () => {
      localStorageRepository.listFiles.mockReturnValue(['latest.json']);
      localStorageRepository.read.mockReturnValue('not-json');

      const result = await repository.getSingle('test-key');

      expect(result).toBeNull();
    });

    test('returns the parsed value from latest.json', async () => {
      localStorageRepository.listFiles.mockReturnValue(['latest.json']);
      localStorageRepository.read.mockReturnValue('{"lastFetchedAt":"x"}');

      const result = await repository.getSingle('test-key');

      expect(result).toEqual({ lastFetchedAt: 'x' });
      expect(localStorageRepository.read).toHaveBeenCalledWith(
        './tmp/cache/test-key/latest.json',
      );
    });
  });

  describe('setSingle', () => {
    test('atomically writes a temp file then renames it to latest.json', async () => {
      await repository.setSingle('test-key', { test: 'value' });

      expect(localStorageRepository.mkdir).toHaveBeenCalledWith(
        './tmp/cache/test-key',
      );
      const writeArgs = localStorageRepository.write.mock.calls[0];
      const writtenPath = writeArgs[0];
      const finalPath = './tmp/cache/test-key/latest.json';
      expect(writtenPath.startsWith(`${finalPath}.`)).toBe(true);
      expect(writtenPath.endsWith('.tmp')).toBe(true);
      expect(writeArgs[1]).toBe('{"test":"value"}');
      expect(localStorageRepository.rename).toHaveBeenCalledWith(
        writtenPath,
        finalPath,
      );
    });

    test('writes to the temp file before renaming it into place', async () => {
      const callOrder: string[] = [];
      localStorageRepository.write.mockImplementation(() => {
        callOrder.push('write');
      });
      localStorageRepository.rename.mockImplementation(() => {
        callOrder.push('rename');
      });

      await repository.setSingle('ordering-key', { ordered: true });

      expect(callOrder).toEqual(['write', 'rename']);
    });
  });

  describe('pending patches', () => {
    const buildPendingRepository = () => {
      const files = new Map<string, string>();
      const localStorageRepository: jest.Mocked<LocalStorageRepository> = {
        statFingerprint: jest.fn((_path: string) => null),
        listFiles: jest.fn((path: string) =>
          [...files.keys()]
            .filter((filePath) => filePath.startsWith(`${path}/`))
            .map((filePath) => filePath.slice(path.length + 1)),
        ),
        read: jest.fn((path: string) => files.get(path) ?? null),
        readOrNull: jest.fn(
          (path: string): string | null => files.get(path) ?? null,
        ),
        write: jest.fn((path: string, value: string): void => {
          files.set(path, value);
        }),
        rename: jest.fn((from: string, to: string) => {
          const value = files.get(from);
          files.delete(from);
          if (value !== undefined) files.set(to, value);
        }),
        mkdir: jest.fn(),
        remove: jest.fn((path: string): void => {
          files.delete(path);
        }),
        tryCreateExclusive: jest.fn((path: string, content = ''): boolean => {
          if (files.has(path)) return false;
          files.set(path, content);
          return true;
        }),
        isProcessAlive: jest.fn((_pid: number) => true),
        readProcessStartTime: jest.fn(
          (_pid: number): string | null => 'start-time',
        ),
        statMtimeMs: jest.fn((_path: string): number | null => null),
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
        tryCreateExclusiveAsync: jest.fn(
          async (path: string, content?: string) =>
            localStorageRepository.tryCreateExclusive(path, content),
        ),
        statMtimeMsAsync: jest.fn(async (path: string) =>
          localStorageRepository.statMtimeMs(path),
        ),
        statFingerprintAsync: jest.fn(async (path: string) =>
          localStorageRepository.statFingerprint(path),
        ),
      } as any;
      const pendingRepository = new LocalStorageCacheRepository(
        localStorageRepository,
        './tmp/cache',
      );
      return { pendingRepository, localStorageRepository, files };
    };

    test('writes a pending payload through a temp file and rename', async () => {
      const { pendingRepository, localStorageRepository, files } =
        buildPendingRepository();

      await pendingRepository.appendPendingPatch('allIssues-project', {
        kind: 'removeIssue',
        itemId: 'item-1',
      });

      expect(localStorageRepository.mkdir).toHaveBeenCalledWith(
        './tmp/cache/allIssues-project.pending',
      );
      const [temporaryPath, finalPath] =
        localStorageRepository.rename.mock.calls[0];
      expect(temporaryPath).toMatch(
        /^\.\/tmp\/cache\/allIssues-project\.pending\/.*\.tmp$/,
      );
      expect(finalPath).toMatch(
        /^\.\/tmp\/cache\/allIssues-project\.pending\/[^/]+\.json$/,
      );
      expect(files.get(finalPath)).toBe(
        '{"kind":"removeIssue","itemId":"item-1"}',
      );
    });

    test('lists pending files in filename order and ignores temporary files', async () => {
      const { pendingRepository, files } = buildPendingRepository();
      const directory = './tmp/cache/key.pending';
      files.set(`${directory}/000000000002.json`, '{"order":2}');
      files.set(`${directory}/000000000001.json`, '{"order":1}');
      files.set(`${directory}/000000000003.json.tmp`, '{"order":3}');

      await expect(
        pendingRepository.listPendingPatches('key'),
      ).resolves.toEqual([
        { fileName: '000000000001.json', payload: { order: 1 } },
        { fileName: '000000000002.json', payload: { order: 2 } },
      ]);
    });

    test('lists pending files synchronously in the same order as the async listing', async () => {
      const { pendingRepository, files } = buildPendingRepository();
      const directory = './tmp/cache/key.pending';
      files.set(`${directory}/000000000002.json`, '{"order":2}');
      files.set(`${directory}/000000000001.json`, '{"order":1}');
      files.set(`${directory}/000000000003.json.tmp`, '{"order":3}');

      expect(pendingRepository.listPendingPatchesSync('key')).toEqual([
        { fileName: '000000000001.json', payload: { order: 1 } },
        { fileName: '000000000002.json', payload: { order: 2 } },
      ]);
    });

    test('logs and retains a corrupt pending file without returning it', async () => {
      const { pendingRepository, files } = buildPendingRepository();
      const error = jest.spyOn(console, 'error').mockImplementation();
      files.set('./tmp/cache/key.pending/corrupt.json', '{not-json');

      await expect(
        pendingRepository.listPendingPatches('key'),
      ).resolves.toEqual([]);

      expect(error).toHaveBeenCalled();
      expect(files.has('./tmp/cache/key.pending/corrupt.json')).toBe(true);
      error.mockRestore();
    });

    test('returns valid pending files and logs each unreadable or corrupt file', async () => {
      const { pendingRepository, localStorageRepository, files } =
        buildPendingRepository();
      const error = jest.spyOn(console, 'error').mockImplementation();
      const directory = './tmp/cache/key.pending';
      files.set(`${directory}/valid.json`, '{"order":1}');
      files.set(`${directory}/corrupt.json`, '{not-json');
      files.set(`${directory}/unreadable.json`, 'ignored');
      localStorageRepository.read.mockImplementation((path: string) => {
        if (path.endsWith('unreadable.json')) {
          throw new Error('read failed');
        }
        return files.get(path) ?? null;
      });

      await expect(
        pendingRepository.listPendingPatches('key'),
      ).resolves.toEqual([{ fileName: 'valid.json', payload: { order: 1 } }]);

      expect(error).toHaveBeenCalledTimes(2);
      expect(files.has(`${directory}/corrupt.json`)).toBe(true);
      expect(files.has(`${directory}/unreadable.json`)).toBe(true);
      error.mockRestore();
    });

    test('removes exactly the requested pending file names', async () => {
      const { pendingRepository, localStorageRepository, files } =
        buildPendingRepository();
      files.set('./tmp/cache/key.pending/keep.json', '{}');
      files.set('./tmp/cache/key.pending/remove.json', '{}');

      await pendingRepository.removePendingPatches('key', ['remove.json']);

      expect(localStorageRepository.remove).toHaveBeenCalledWith(
        './tmp/cache/key.pending/remove.json',
      );
      expect(files.has('./tmp/cache/key.pending/keep.json')).toBe(true);
      expect(files.has('./tmp/cache/key.pending/remove.json')).toBe(false);
    });
  });

  describe('withLock', () => {
    const cachePath = './tmp/cache';

    const buildTrackedLock = () => {
      const heldLockPaths = new Set<string>();
      const tokenByLockPath = new Map<string, string>();
      localStorageRepository.tryCreateExclusive.mockImplementation(
        (path: string, content = '') => {
          if (heldLockPaths.has(path)) {
            return false;
          }
          heldLockPaths.add(path);
          tokenByLockPath.set(path, content);
          return true;
        },
      );
      localStorageRepository.readOrNull.mockImplementation(
        (path: string) => tokenByLockPath.get(path) ?? null,
      );
      localStorageRepository.remove.mockImplementation((path: string) => {
        heldLockPaths.delete(path);
        tokenByLockPath.delete(path);
      });
      return heldLockPaths;
    };

    test('runs fn and returns its result when the lock is uncontended', async () => {
      buildTrackedLock();
      localStorageRepository.statMtimeMs.mockReturnValue(null);
      const lockPath = `${cachePath}/project-key/.write.lock`;

      const result = await repository.withLock(
        'project-key',
        async () => 'ran',
      );

      expect(result).toBe('ran');
      expect(localStorageRepository.mkdir).toHaveBeenCalledWith(
        `${cachePath}/project-key`,
      );
      expect(localStorageRepository.tryCreateExclusive).toHaveBeenCalledWith(
        lockPath,
        expect.any(String),
      );
      expect(localStorageRepository.readOrNull).toHaveBeenCalledWith(lockPath);
      expect(localStorageRepository.remove).toHaveBeenCalledWith(
        `${cachePath}/project-key/.write.lock`,
      );
    });

    test('a second call for the same key does not start fn until the first call finishes and releases the lock', async () => {
      buildTrackedLock();
      localStorageRepository.statMtimeMs.mockReturnValue(1_000);
      const fakeSleep: Sleep = jest.fn(async () => {
        await new Promise<void>((resolve) => {
          const channel = new realMessageChannel();
          channel.port1.onmessage = () => {
            channel.port1.close();
            channel.port2.close();
            resolve();
          };
          channel.port2.postMessage(undefined);
        });
      });
      const fakeNow = () => 1_050;
      const order: string[] = [];
      let resolveFirst: () => void = () => {};

      const first = jest.fn(async () => {
        order.push('first-start');
        await new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
        order.push('first-end');
        return 'first-result';
      });
      const second = jest.fn(async () => {
        order.push('second-start');
        return 'second-result';
      });
      const waitForInvocation = async (fn: jest.Mock, name: string) => {
        for (let attempt = 0; attempt < 1_000; attempt += 1) {
          if (fn.mock.calls.length > 0) return;
          await Promise.resolve();
        }
        throw new Error(`Timed out waiting for ${name} to be called`);
      };

      const firstCall = repository.withLock(
        'same-key',
        first,
        fakeSleep,
        fakeNow,
      );
      const secondCall = repository.withLock(
        'same-key',
        second,
        fakeSleep,
        fakeNow,
      );

      await waitForInvocation(first, 'first');
      expect(second).not.toHaveBeenCalled();

      resolveFirst();
      const [firstResult, secondResult] = await Promise.all([
        firstCall,
        secondCall,
      ]);

      expect(order).toEqual(['first-start', 'first-end', 'second-start']);
      expect(firstResult).toBe('first-result');
      expect(secondResult).toBe('second-result');
      expect(localStorageRepository.tryCreateExclusive).toHaveBeenCalledWith(
        `${cachePath}/same-key/.write.lock`,
        expect.any(String),
      );
    });

    test('a call for a different key is not blocked by a lock held on another key', async () => {
      buildTrackedLock();
      localStorageRepository.statMtimeMs.mockReturnValue(null);
      const order: string[] = [];
      let resolveFirst: () => void = () => {};

      const first = jest.fn(async () => {
        order.push('first-start');
        await new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
        order.push('first-end');
        return 'first-result';
      });
      const second = jest.fn(async () => {
        order.push('second-start');
        return 'second-result';
      });

      const firstCall = repository.withLock('key-a', first);
      const secondCall = repository.withLock('key-b', second);

      const secondResult = await secondCall;

      expect(secondResult).toBe('second-result');
      expect(order).toEqual(['first-start', 'second-start']);

      resolveFirst();
      await firstCall;
    });

    test('releases the lock even when fn throws, so a later acquire on the same key still succeeds', async () => {
      buildTrackedLock();
      localStorageRepository.statMtimeMs.mockReturnValue(null);
      const failure = new Error('boom');

      await expect(
        repository.withLock('throwing-key', async () => {
          throw failure;
        }),
      ).rejects.toThrow(failure);

      expect(localStorageRepository.remove).toHaveBeenCalledWith(
        `${cachePath}/throwing-key/.write.lock`,
      );
      expect(localStorageRepository.tryCreateExclusive).toHaveBeenCalledWith(
        `${cachePath}/throwing-key/.write.lock`,
        expect.any(String),
      );

      const recovered = await repository.withLock(
        'throwing-key',
        async () => 'recovered',
      );

      expect(recovered).toBe('recovered');
    });

    test('takes over a lock file older than the stale timeout instead of waiting for it to be released', async () => {
      let writtenToken: string | undefined;
      localStorageRepository.tryCreateExclusive
        .mockReturnValueOnce(false)
        .mockImplementationOnce((path: string, content = '') => {
          writtenToken = content;
          return true;
        });
      const now = 1_000_000;
      localStorageRepository.statMtimeMs.mockReturnValue(
        now - PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS,
      );
      localStorageRepository.readOrNull.mockImplementation(
        () => writtenToken ?? null,
      );
      const fakeSleep: Sleep = jest.fn(async () => {
        await Promise.resolve();
      });
      const fakeNow = () => now;
      const lockPath = `${cachePath}/stale-key/.write.lock`;

      const result = await repository.withLock(
        'stale-key',
        async () => 'ran-after-takeover',
        fakeSleep,
        fakeNow,
      );

      expect(result).toBe('ran-after-takeover');
      expect(localStorageRepository.tryCreateExclusive).toHaveBeenCalledTimes(
        2,
      );
      expect(localStorageRepository.tryCreateExclusive).toHaveBeenCalledWith(
        lockPath,
        expect.any(String),
      );
      expect(localStorageRepository.readOrNull).toHaveBeenCalledWith(lockPath);
      expect(localStorageRepository.remove).toHaveBeenCalledWith(
        `${cachePath}/stale-key/.write.lock`,
      );
      expect(fakeSleep).not.toHaveBeenCalled();
    });

    test('rejects with an Error naming the lock and key when the lock cannot be acquired within the acquire timeout', async () => {
      localStorageRepository.tryCreateExclusive.mockReturnValue(false);
      localStorageRepository.statMtimeMs.mockReturnValue(null);
      const startNow = 2_000_000;
      let nowCallCount = 0;
      const fakeNow = jest.fn(() => {
        nowCallCount += 1;
        return nowCallCount === 1
          ? startNow
          : startNow + PROJECT_CACHE_LOCK_ACQUIRE_TIMEOUT_MS + 1;
      });
      const fakeSleep: Sleep = jest.fn(async () => {
        await Promise.resolve();
      });
      const fn = jest.fn(async () => 'never-runs');

      let thrown: unknown;
      try {
        await repository.withLock('stuck-key', fn, fakeSleep, fakeNow);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(Error);
      if (!(thrown instanceof Error))
        throw new Error('Expected Error instance');
      expect(thrown.message).toMatch(/lock/i);
      expect(thrown.message).toContain('stuck-key');
      expect(fn).not.toHaveBeenCalled();
      expect(fakeSleep).not.toHaveBeenCalled();
    });

    test('a slow holder releasing late does not delete a lock file that a later stale-timeout takeover has already reclaimed and is still actively using', async () => {
      const lockPath = `${cachePath}/race-key/.write.lock`;
      let locked = false;
      const lockFileContents = new Map<string, string>();
      const removeCallPaths: string[] = [];

      localStorageRepository.tryCreateExclusive.mockImplementation(
        (path: string, content = '') => {
          if (path === lockPath) {
            if (locked) return false;
            locked = true;
          }
          lockFileContents.set(path, content);
          return true;
        },
      );
      localStorageRepository.readOrNull.mockImplementation(
        (path: string) => lockFileContents.get(path) ?? null,
      );
      localStorageRepository.remove.mockImplementation((path: string) => {
        if (path === lockPath) {
          removeCallPaths.push(path);
          locked = false;
        }
        lockFileContents.delete(path);
      });
      localStorageRepository.statMtimeMs.mockReturnValue(
        -PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS,
      );

      let resolveSlowHolder: () => void = () => {};
      const slowHolderFn = jest.fn(async () => {
        await new Promise<void>((resolve) => {
          resolveSlowHolder = resolve;
        });
        return 'slow-holder-result';
      });
      let resolveTakeover: () => void = () => {};
      const takeoverFn = jest.fn(async () => {
        await new Promise<void>((resolve) => {
          resolveTakeover = resolve;
        });
        return 'takeover-result';
      });
      const waitForInvocation = async (fn: jest.Mock, name: string) => {
        for (let attempt = 0; attempt < 1_000; attempt += 1) {
          if (fn.mock.calls.length > 0) return;
          await Promise.resolve();
        }
        throw new Error(`Timed out waiting for ${name} to be called`);
      };

      const slowHolderCall = repository.withLock('race-key', slowHolderFn);
      await waitForInvocation(slowHolderFn, 'slowHolderFn');
      expect(slowHolderFn).toHaveBeenCalled();
      const tokenWrittenBySlowHolder = lockFileContents.get(lockPath);
      expect(tokenWrittenBySlowHolder).toBeDefined();

      const takeoverCall = repository.withLock('race-key', takeoverFn);
      await waitForInvocation(takeoverFn, 'takeoverFn');
      expect(takeoverFn).toHaveBeenCalled();
      const tokenWrittenByTakeover = lockFileContents.get(lockPath);
      expect(tokenWrittenByTakeover).toBeDefined();
      expect(tokenWrittenByTakeover).not.toBe(tokenWrittenBySlowHolder);
      const removeCallPathsAfterTakeoverReclaimsTheStaleLock = [
        ...removeCallPaths,
      ];
      expect(removeCallPathsAfterTakeoverReclaimsTheStaleLock).toEqual([
        lockPath,
      ]);

      resolveSlowHolder();
      const slowHolderResult = await slowHolderCall;

      expect(slowHolderResult).toBe('slow-holder-result');
      const removeCallPathsAfterSlowHolderReleasesWhileTakeoverStillRuns = [
        ...removeCallPaths,
      ];
      expect(
        removeCallPathsAfterSlowHolderReleasesWhileTakeoverStillRuns,
      ).toEqual([lockPath]);
      expect(lockFileContents.get(lockPath)).toBe(tokenWrittenByTakeover);

      resolveTakeover();
      const takeoverResult = await takeoverCall;

      expect(takeoverResult).toBe('takeover-result');
      const removeCallPathsAfterTakeoverReleasesItsOwnCompletedLock = [
        ...removeCallPaths,
      ];
      expect(removeCallPathsAfterTakeoverReleasesItsOwnCompletedLock).toEqual([
        lockPath,
        lockPath,
      ]);
      expect(lockFileContents.has(lockPath)).toBe(false);
    });
  });
});
