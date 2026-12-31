import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { withExclusiveFileLock } from './fileLock';

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const runWithTemporaryDirectory = async (
  run: (directory: string) => Promise<void>,
): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'file-lock-'));
  try {
    await run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

describe('withExclusiveFileLock', () => {
  it('refreshes a held lock before it becomes stale', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const lockPath = join(directory, 'status.lock');
      const holder = withExclusiveFileLock(
        lockPath,
        async () => {
          await sleep(900);
        },
        10000,
        400,
      );
      await sleep(650);
      const refreshedMtimeMs = statSync(lockPath).mtimeMs;

      await expect(
        withExclusiveFileLock(lockPath, async () => undefined, 100, 400),
      ).rejects.toThrow(`Could not acquire lock ${lockPath}`);
      expect(statSync(lockPath).mtimeMs).toBeGreaterThanOrEqual(
        refreshedMtimeMs,
      );
      await holder;
    });
  });

  it('removes an abandoned lock after it becomes stale', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const lockPath = join(directory, 'status.lock');
      writeFileSync(lockPath, '');
      const staleAt = new Date(Date.now() - 500);
      utimesSync(lockPath, staleAt, staleAt);

      await expect(
        withExclusiveFileLock(lockPath, async () => 'acquired', 1000, 400),
      ).resolves.toBe('acquired');
    });
  });
});
