import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileSystemWorkerLaunchHostLock } from './FileSystemWorkerLaunchHostLock';

const resolvesWithin = async (
  promise: Promise<unknown>,
  milliseconds: number,
): Promise<boolean> =>
  Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(false), milliseconds),
    ),
  ]);

describe('FileSystemWorkerLaunchHostLock', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-lock-test-'));
  });

  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  it('makes a second acquirer of the same host wait until the first releases', async () => {
    const lock = new FileSystemWorkerLaunchHostLock(directory);
    const release = await lock.acquire('remote-a');
    const second = lock.acquire('remote-a');

    expect(await resolvesWithin(second, 300)).toBe(false);
    release();
    const secondRelease = await second;
    expect(secondRelease).toEqual(expect.any(Function));
    secondRelease();
  });

  it('does not block a different host', async () => {
    const lock = new FileSystemWorkerLaunchHostLock(directory);
    await lock.acquire('remote-a');
    expect(await resolvesWithin(lock.acquire('remote-b'), 300)).toBe(true);
  });

  it('breaks a lock older than the stale limit', async () => {
    const lock = new FileSystemWorkerLaunchHostLock(directory);
    const lockPath = path.join(directory, 'remote-a.lock');
    fs.mkdirSync(lockPath);
    const old = new Date(Date.now() - 11 * 60 * 1000);
    fs.utimesSync(lockPath, old, old);
    expect(await resolvesWithin(lock.acquire('remote-a'), 300)).toBe(true);
  });
});
