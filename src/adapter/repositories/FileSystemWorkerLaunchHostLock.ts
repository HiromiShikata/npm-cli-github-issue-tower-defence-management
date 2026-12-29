import * as fs from 'fs';
import * as path from 'path';
import type { WorkerLaunchHostLock } from '../../domain/usecases/adapter-interfaces/WorkerLaunchHostLock';

const STALE_LOCK_AFTER_MS = 10 * 60 * 1000;
const LOCK_OWNER_FILE_NAME = 'owner.json';

const errorCodeOf = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : undefined;

const LOCK_RETRY_INTERVAL_MS = 200;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCodeOf(error) === 'EPERM';
  }
};

const ownerPidOf = (lockPath: string): number | null => {
  try {
    const owner: unknown = JSON.parse(
      fs.readFileSync(path.join(lockPath, LOCK_OWNER_FILE_NAME), 'utf8'),
    );
    if (
      typeof owner === 'object' &&
      owner !== null &&
      'pid' in owner &&
      typeof owner.pid === 'number'
    ) {
      return owner.pid;
    }
    return null;
  } catch {
    return null;
  }
};

export class FileSystemWorkerLaunchHostLock implements WorkerLaunchHostLock {
  constructor(private readonly lockDirectoryPath: string) {}

  acquire = async (hostName: string): Promise<() => void> => {
    for (;;) {
      const release = this.tryAcquire(hostName);
      if (release !== null) return release;
      await sleep(LOCK_RETRY_INTERVAL_MS);
    }
  };

  private tryAcquire = (hostName: string): (() => void) | null => {
    fs.mkdirSync(this.lockDirectoryPath, { recursive: true });
    const lockPath = path.join(
      this.lockDirectoryPath,
      `${encodeURIComponent(hostName)}.lock`,
    );
    for (;;) {
      try {
        fs.mkdirSync(lockPath);
      } catch (error) {
        const code = errorCodeOf(error);
        if (code === 'ENOENT') continue;
        if (code !== 'EEXIST') throw error;
        if (!this.isStale(lockPath)) return null;
        fs.rmSync(lockPath, { recursive: true, force: true });
        continue;
      }
      fs.writeFileSync(
        path.join(lockPath, LOCK_OWNER_FILE_NAME),
        JSON.stringify({ pid: process.pid }),
      );
      return () => fs.rmSync(lockPath, { recursive: true, force: true });
    }
  };

  private isStale = (lockPath: string): boolean => {
    const ownerPid = ownerPidOf(lockPath);
    if (ownerPid !== null && !isProcessAlive(ownerPid)) return true;
    return Date.now() - fs.statSync(lockPath).mtimeMs > STALE_LOCK_AFTER_MS;
  };
}
