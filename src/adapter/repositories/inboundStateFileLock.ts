import fs from 'fs';
import path from 'path';

export const withInboundStateFileLock = async <T>(
  filePath: string,
  action: () => Promise<T>,
  lockName = 'inbound wake state lock',
): Promise<T> => {
  const lockPath = `${filePath}.lock`;
  await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      await fs.promises.mkdir(lockPath);
      try {
        return await action();
      } finally {
        await fs.promises.rm(lockPath, { recursive: true, force: true });
      }
    } catch (error) {
      if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error) ||
        error.code !== 'EEXIST'
      )
        throw error;
      try {
        const lock = await fs.promises.stat(lockPath);
        if (Date.now() - lock.mtimeMs > 30000)
          await fs.promises.rm(lockPath, { recursive: true, force: true });
      } catch (statError) {
        if (
          typeof statError !== 'object' ||
          statError === null ||
          !('code' in statError) ||
          statError.code !== 'ENOENT'
        )
          throw statError;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  throw new Error(`could not acquire ${lockName}: ${lockPath}`);
};
