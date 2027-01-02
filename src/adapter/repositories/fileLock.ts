import { open, stat, unlink, utimes } from 'fs/promises';

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const errorCode = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : undefined;

export const withExclusiveFileLock = async <T>(
  lockPath: string,
  action: () => Promise<T>,
  timeoutMs = 10000,
  staleMs = 60000,
): Promise<T> => {
  const startedAt = Date.now();
  while (true) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.close();
      break;
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
      try {
        const lockStat = await stat(lockPath);
        if (Date.now() - lockStat.mtimeMs > staleMs) {
          await unlink(lockPath);
          continue;
        }
      } catch (statError) {
        if (errorCode(statError) !== 'ENOENT') throw statError;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        throw new Error(`Could not acquire lock ${lockPath}`, { cause: error });
      }
      await sleep(50);
    }
  }
  const refreshInterval = setInterval(() => {
    const now = new Date();
    void utimes(lockPath, now, now).catch((error: unknown) => {
      if (errorCode(error) !== 'ENOENT') {
        console.error(
          `Could not refresh lock ${lockPath}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    });
  }, staleMs / 4);
  try {
    return await action();
  } finally {
    clearInterval(refreshInterval);
    await unlink(lockPath).catch((error: unknown) => {
      if (errorCode(error) !== 'ENOENT') throw error;
    });
  }
};
