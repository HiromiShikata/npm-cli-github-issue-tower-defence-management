import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
type DeferredConsoleWriteQueueModule = {
  DEFERRED_CONSOLE_WRITE_RETRY_INTERVAL_MS: number;
  deferConsoleWriteUntilLockIsFree: (input: {
    queueKey: string;
    lockPath: string;
    write: () => void;
    coalesceKey?: string;
    onError: (error: unknown) => void;
  }) => 'written' | 'deferred';
  hasPendingDeferredConsoleWrites: () => boolean;
  waitForDeferredConsoleWrites: () => Promise<void>;
};

const {
  DEFERRED_CONSOLE_WRITE_RETRY_INTERVAL_MS,
  deferConsoleWriteUntilLockIsFree,
  hasPendingDeferredConsoleWrites,
  waitForDeferredConsoleWrites,
} = jest.requireActual<DeferredConsoleWriteQueueModule>(
  './consoleDeferredWriteQueue',
);

describe('deferConsoleWriteUntilLockIsFree', () => {
  let directory: string;
  let nowSpy: jest.SpyInstance;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-deferred-'));
    const fixedNowMs = Date.parse('2027-01-02T00:00:00Z');
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(fixedNowMs);
  });

  afterEach(() => {
    nowSpy.mockRestore();
    fs.rmSync(directory, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  const createLock = (queueKey: string): string => {
    const lockPath = path.join(directory, queueKey, '.console-list-write.lock');
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, 'holder');
    return lockPath;
  };

  test.each([
    ['storage-a/project-a', 'storage-b/project-a'],
    ['storage-a/project-a', 'storage-a/project-b'],
  ])('drains independent queues for %s and %s', async (firstKey, secondKey) => {
    const firstLockPath = createLock(firstKey);
    const secondLockPath = createLock(secondKey);
    const writes: string[] = [];

    expect(
      deferConsoleWriteUntilLockIsFree({
        queueKey: firstKey,
        lockPath: firstLockPath,
        write: () => writes.push(firstKey),
        onError: () => undefined,
      }),
    ).toBe('deferred');
    expect(
      deferConsoleWriteUntilLockIsFree({
        queueKey: secondKey,
        lockPath: secondLockPath,
        write: () => writes.push(secondKey),
        onError: () => undefined,
      }),
    ).toBe('deferred');

    fs.unlinkSync(secondLockPath);
    await new Promise((resolve) =>
      setTimeout(resolve, DEFERRED_CONSOLE_WRITE_RETRY_INTERVAL_MS * 2),
    );
    expect(writes).toEqual([secondKey]);
    expect(hasPendingDeferredConsoleWrites()).toBe(true);
    fs.unlinkSync(firstLockPath);
    await waitForDeferredConsoleWrites();
    expect(writes).toEqual([secondKey, firstKey]);
  });

  test('runs deferred writes in request order, including writes arriving behind a non-empty queue', async () => {
    const lockPath = createLock('ordered');
    const writes: string[] = [];
    const write = (value: string) => () => writes.push(value);

    deferConsoleWriteUntilLockIsFree({
      queueKey: 'ordered',
      lockPath,
      write: write('first'),
      onError: () => undefined,
    });
    deferConsoleWriteUntilLockIsFree({
      queueKey: 'ordered',
      lockPath,
      write: write('second'),
      onError: () => undefined,
    });
    fs.unlinkSync(lockPath);
    deferConsoleWriteUntilLockIsFree({
      queueKey: 'ordered',
      lockPath,
      write: write('third'),
      onError: () => undefined,
    });

    await waitForDeferredConsoleWrites();
    expect(writes).toEqual(['first', 'second', 'third']);
  });

  test('coalesces rebuilds, reports a throwing write, and continues draining', async () => {
    const lockPath = createLock('coalesced');
    const writes: string[] = [];
    const errors: unknown[] = [];

    for (const value of ['old', 'new', 'latest']) {
      deferConsoleWriteUntilLockIsFree({
        queueKey: 'coalesced',
        lockPath,
        coalesceKey: 'rebuild',
        write: () => writes.push(value),
        onError: (error: unknown) => errors.push(error),
      });
    }
    deferConsoleWriteUntilLockIsFree({
      queueKey: 'coalesced',
      lockPath,
      write: () => {
        throw new Error('write failed');
      },
      onError: (error: unknown) => errors.push(error),
    });
    deferConsoleWriteUntilLockIsFree({
      queueKey: 'coalesced',
      lockPath,
      write: () => writes.push('remaining'),
      onError: (error: unknown) => errors.push(error),
    });
    fs.unlinkSync(lockPath);

    await waitForDeferredConsoleWrites();
    expect(writes).toEqual(['latest', 'remaining']);
    expect(errors).toHaveLength(1);
  });

  test('keeps the retry timer referenced while work is pending', () => {
    const lockPath = createLock('referenced');
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    deferConsoleWriteUntilLockIsFree({
      queueKey: 'referenced',
      lockPath,
      write: () => undefined,
      onError: () => undefined,
    });
    const timer: unknown = setTimeoutSpy.mock.results.at(-1)?.value;
    if (typeof timer !== 'object' || timer === null || !('hasRef' in timer)) {
      throw new Error('Expected a timer handle');
    }
    const hasRef: unknown = timer.hasRef;
    if (typeof hasRef !== 'function') {
      throw new Error('Expected a hasRef method');
    }
    expect(Reflect.apply(hasRef, timer, [])).toBe(true);
    setTimeoutSpy.mockRestore();
  });

  test.each([
    ['stale', 30_001, true],
    ['fresh', 29_999, false],
  ])(
    '%s lock is handled according to the 30 second expiry',
    (name, ageMs, removed) => {
      const lockPath = createLock(name);
      const lockTime = new Date('2026-06-01T00:00:00.000Z');
      fs.utimesSync(lockPath, lockTime, lockTime);
      // The clock is set from the mtime the filesystem stored, not from the
      // requested one, so the lock's age is exactly ageMs whatever precision
      // the filesystem keeps.
      const storedMtimeMs = fs.statSync(lockPath).mtimeMs;
      jest.spyOn(Date, 'now').mockReturnValue(storedMtimeMs + ageMs);
      const result = deferConsoleWriteUntilLockIsFree({
        queueKey: name,
        lockPath,
        write: () => undefined,
        onError: () => undefined,
      });
      expect(result).toBe(removed ? 'written' : 'deferred');
      expect(fs.existsSync(lockPath)).toBe(!removed);
    },
  );

  test('removes the lock when a write throws', () => {
    const lockPath = path.join(
      directory,
      'throwing',
      '.console-list-write.lock',
    );
    expect(() =>
      deferConsoleWriteUntilLockIsFree({
        queueKey: 'throwing',
        lockPath,
        write: () => {
          throw new Error('write failed');
        },
        onError: () => undefined,
      }),
    ).not.toThrow();
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});
