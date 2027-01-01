import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as fsPromises from 'fs/promises';

jest.mock('fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('fs/promises')>('fs/promises');
  return {
    ...actual,
    utimes: jest.fn(actual.utimes),
  };
});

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

  it('reports a non-missing lock refresh failure', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const lockPath = join(directory, 'status.lock');
      const error = Object.assign(new Error('refresh failed'), { code: 'EIO' });
      jest.mocked(fsPromises.utimes).mockRejectedValue(error);
      const reportError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {});

      await withExclusiveFileLock(
        lockPath,
        async () => {
          await sleep(60);
        },
        1000,
        40,
      );

      expect(reportError).toHaveBeenCalled();
    });
  });
});
