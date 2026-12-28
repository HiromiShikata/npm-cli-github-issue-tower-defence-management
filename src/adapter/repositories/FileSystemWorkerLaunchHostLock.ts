import * as fs from 'fs';
import * as path from 'path';
import type { WorkerLaunchHostLock } from '../../domain/usecases/adapter-interfaces/WorkerLaunchHostLock';

const LOCK_RETRY_INTERVAL_MS = 200;
const STALE_LOCK_AFTER_MS = 10 * 60 * 1000;

// instanceof Error is unreliable across realms, so the code is read structurally.
const errorCodeOf = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : undefined;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

// A lock is a directory created with mkdir, which is atomic. Every schedule process on the
// machine shares the same directory, so the lock is held per host across processes.
export class FileSystemWorkerLaunchHostLock implements WorkerLaunchHostLock {
  constructor(private readonly lockDirectoryPath: string) {}

  acquire = async (hostName: string): Promise<() => void> => {
    fs.mkdirSync(this.lockDirectoryPath, { recursive: true });
    const lockPath = path.join(
      this.lockDirectoryPath,
      `${encodeURIComponent(hostName)}.lock`,
    );
    for (;;) {
      try {
        fs.mkdirSync(lockPath);
        return () => fs.rmSync(lockPath, { recursive: true, force: true });
      } catch (error) {
        if (errorCodeOf(error) !== 'EEXIST') {
          throw error;
        }
        const ageMs = Date.now() - fs.statSync(lockPath).mtimeMs;
        if (ageMs > STALE_LOCK_AFTER_MS) {
          fs.rmSync(lockPath, { recursive: true, force: true });
          continue;
        }
        await sleep(LOCK_RETRY_INTERVAL_MS);
      }
    }
  };
}
