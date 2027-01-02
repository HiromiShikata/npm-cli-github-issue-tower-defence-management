import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { InboundCommentLock } from '../../domain/usecases/adapter-interfaces/InboundCommentLock';

const RETRY_INTERVAL_MILLISECONDS = 200;
const ACQUIRE_TIMEOUT_MILLISECONDS = 60000;

const errorCodeOf = (error: unknown): string | null =>
  typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : null;

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCodeOf(error) !== 'ESRCH';
  }
};

export class NodeFileInboundCommentLock implements InboundCommentLock {
  constructor(private readonly lockDirectoryPath: string) {}

  async withLock<T>(lockKey: string, action: () => Promise<T>): Promise<T> {
    const lockFilePath = path.join(
      this.lockDirectoryPath,
      `${crypto.createHash('sha256').update(lockKey).digest('hex')}.lock`,
    );
    await fs.promises.mkdir(this.lockDirectoryPath, { recursive: true });
    await this.acquire(lockFilePath);
    try {
      return await action();
    } finally {
      await fs.promises.rm(lockFilePath, { force: true });
    }
  }

  private async acquire(lockFilePath: string): Promise<void> {
    const deadline = Date.now() + ACQUIRE_TIMEOUT_MILLISECONDS;
    for (;;) {
      try {
        const handle = await fs.promises.open(lockFilePath, 'wx');
        try {
          await handle.writeFile(String(process.pid));
        } finally {
          await handle.close();
        }
        return;
      } catch (error) {
        if (errorCodeOf(error) !== 'EEXIST') throw error;
      }
      const holderPid = await this.holderPidOf(lockFilePath);
      if (holderPid !== null && !isProcessAlive(holderPid)) {
        await fs.promises.rm(lockFilePath, { force: true });
        continue;
      }
      if (Date.now() >= deadline)
        throw new Error(
          `comment lock ${lockFilePath} is still held by process ${holderPid ?? 'unknown'} after ${ACQUIRE_TIMEOUT_MILLISECONDS} milliseconds`,
        );
      await new Promise((resolve) =>
        setTimeout(resolve, RETRY_INTERVAL_MILLISECONDS),
      );
    }
  }

  private async holderPidOf(lockFilePath: string): Promise<number | null> {
    let content: string;
    try {
      content = await fs.promises.readFile(lockFilePath, 'utf8');
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return null;
      throw error;
    }
    const pid = Number(content.trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  }
}
