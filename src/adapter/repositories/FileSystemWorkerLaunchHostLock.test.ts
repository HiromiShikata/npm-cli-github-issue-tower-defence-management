import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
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

  const writeOwnedLock = (hostName: string, pid: number, ageMs: number) => {
    const lockPath = path.join(directory, `${hostName}.lock`);
    fs.mkdirSync(lockPath);
    fs.writeFileSync(
      path.join(lockPath, 'owner.json'),
      JSON.stringify({ pid }),
    );
    const old = new Date(Date.now() - ageMs);
    fs.utimesSync(lockPath, old, old);
    return lockPath;
  };

  it('makes a second acquirer of a held host wait until the first releases', async () => {
    const lock = new FileSystemWorkerLaunchHostLock(directory);
    const release = await lock.acquire('remote-a');
    const second = lock.acquire('remote-a');

    expect(await resolvesWithin(second, 400)).toBe(false);
    release();
    const secondRelease = await second;
    expect(secondRelease).toEqual(expect.any(Function));
    secondRelease();
  });

  it('does not block a different host', async () => {
    const lock = new FileSystemWorkerLaunchHostLock(directory);
    await lock.acquire('remote-a');
    expect(await resolvesWithin(lock.acquire('remote-b'), 400)).toBe(true);
  });

  it('breaks a lock whose owning process has exited', async () => {
    const exited = spawnSync(process.execPath, ['-e', '']);
    writeOwnedLock('remote-a', exited.pid ?? 0, 0);
    const lock = new FileSystemWorkerLaunchHostLock(directory);
    expect(await resolvesWithin(lock.acquire('remote-a'), 400)).toBe(true);
  });

  it('keeps waiting on a fresh lock whose owning process is alive', async () => {
    writeOwnedLock('remote-a', process.pid, 0);
    const lock = new FileSystemWorkerLaunchHostLock(directory);
    expect(await resolvesWithin(lock.acquire('remote-a'), 400)).toBe(false);
  });

  it('breaks a lock older than the stale limit even when its owner is alive', async () => {
    writeOwnedLock('remote-a', process.pid, 11 * 60 * 1000);
    const lock = new FileSystemWorkerLaunchHostLock(directory);
    expect(await resolvesWithin(lock.acquire('remote-a'), 400)).toBe(true);
  });
});
