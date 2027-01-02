import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  LocalStorageCacheRepository,
} from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';

const wait = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const slowFilesystemOperation = (
  method:
    | 'writeFile'
    | 'readFile'
    | 'readdir'
    | 'mkdir'
    | 'rename'
    | 'open'
    | 'link'
    | 'rm'
    | 'stat'
    | 'unlink',
): void => {
  const original = fs.promises[method] as unknown as (...args: unknown[]) => Promise<unknown>;
  const spy = jest.spyOn(fs.promises, method);
  (spy as jest.Mock).mockImplementation(async (...args: unknown[]) => {
    await wait(150);
    return Reflect.apply(original, fs.promises, args);
  });
};

const buildIssueCache = (cachePath: string) =>
  new LocalStorageCacheRepository(new LocalStorageRepository(), cachePath);

describe('LocalStorageCacheRepository asynchronous operations', () => {
  let temporaryDirectory: string;

  beforeEach(() => {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'local-cache-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(temporaryDirectory, { force: true, recursive: true });
  });

  test('keeps the event loop running during asynchronous cache reads and writes', async () => {
    for (const method of [
      'writeFile',
      'readFile',
      'readdir',
      'mkdir',
      'rename',
      'open',
      'link',
      'rm',
      'stat',
      'unlink',
    ] as const) {
      slowFilesystemOperation(method);
    }

    const repository = buildIssueCache(temporaryDirectory);
    const assertTimerRunsBefore = async (
      operationFactory: () => Promise<unknown>,
    ): Promise<void> => {
      let timerRan = false;
      let operationCompleted = false;
      const timer = new Promise<void>((resolve) =>
        setTimeout(() => {
          timerRan = true;
          resolve();
        }, 0),
      );
      const operation = operationFactory().then(() => {
        operationCompleted = true;
      });
      await timer;
      expect(timerRan).toBe(true);
      expect(operationCompleted).toBe(false);
      await operation;
    };

    await assertTimerRunsBefore(() => repository.setSingle('single', { value: 1 }));
    await assertTimerRunsBefore(() => repository.getSingle('single'));
    await assertTimerRunsBefore(() => repository.set('versioned', { value: 2 }));
    await assertTimerRunsBefore(() => repository.getLatest('versioned'));
    await assertTimerRunsBefore(() =>
      repository.appendPendingPatch('pending', { kind: 'change', itemId: '1' }),
    );
    await assertTimerRunsBefore(() => repository.listPendingPatches('pending'));
    await assertTimerRunsBefore(() => repository.getSingleFingerprint('single'));
    await assertTimerRunsBefore(() => repository.withLock('locked', async () => 'locked'));
  });

  test('stores and retrieves single and timestamped values and removes temporary files', async () => {
    const repository = buildIssueCache(temporaryDirectory);
    const singleValue = { name: 'single' };
    await repository.setSingle('single-key', singleValue);

    expect(fs.readFileSync(path.join(temporaryDirectory, 'single-key', 'latest.json'), 'utf8')).toBe(
      JSON.stringify(singleValue),
    );
    await expect(repository.getSingle('single-key')).resolves.toEqual(singleValue);

    const timestampedValue = { name: 'timestamped' };
    await repository.set('versioned-key', timestampedValue);
    const versionedDirectory = path.join(temporaryDirectory, 'versioned-key');
    const versionedFiles = fs.readdirSync(versionedDirectory);
    expect(versionedFiles).toEqual([expect.stringMatching(/^.*\.json$/)]);
    await expect(repository.getLatest('versioned-key')).resolves.toEqual({
      value: timestampedValue,
      timestamp: new Date(`${versionedFiles[0].slice(0, 19)}Z`),
    });
    expect(versionedFiles.some((file) => file.endsWith('.tmp'))).toBe(false);
  });

  test('withLock returns the callback result and releases the lock file', async () => {
    const repository = buildIssueCache(temporaryDirectory);
    await expect(repository.withLock('project', async () => 'result')).resolves.toBe('result');
    expect(fs.existsSync(path.join(temporaryDirectory, 'project', '.write.lock'))).toBe(false);
  });

  test('throws ProjectCacheLockBusyError when a second lock cannot acquire before the timeout', async () => {
    const repository = buildIssueCache(temporaryDirectory);
    const lockDirectory = path.join(temporaryDirectory, 'busy-project');
    const lockPath = path.join(lockDirectory, '.write.lock');
    fs.mkdirSync(lockDirectory, { recursive: true });
    const processStartTime = new LocalStorageRepository().readProcessStartTime(process.pid);
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        token: 'held-token',
        pid: process.pid,
        processStartTime,
        commandName: 'holder',
        acquiredAt: new Date().toISOString(),
      }),
    );

    const second = repository.withLock(
      'busy-project',
      async () => 'not reached',
      undefined,
      undefined,
      0,
    );

    await expect(second).rejects.toThrow(/Timed out waiting for project cache lock/);
    fs.rmSync(lockPath, { force: true });
  });

  test('listPendingPatchesSync returns a plain value matching the asynchronous listing', async () => {
    const repository = buildIssueCache(temporaryDirectory);
    const pendingDirectory = path.join(temporaryDirectory, 'pending.pending');
    fs.mkdirSync(pendingDirectory, { recursive: true });
    fs.writeFileSync(path.join(pendingDirectory, '000000000002.json'), '{"order":2}');
    fs.writeFileSync(path.join(pendingDirectory, '000000000001.json'), '{"order":1}');
    fs.writeFileSync(path.join(pendingDirectory, '000000000003.json.tmp'), '{"order":3}');

    const syncResult = repository.listPendingPatchesSync('pending');
    expect(syncResult).not.toBeInstanceOf(Promise);
    await expect(repository.listPendingPatches('pending')).resolves.toEqual(syncResult);
  });
});
