import {
  durableWriteText,
  type ConsoleV2DurableFileSystem,
} from './consoleV2DurableFileSystem';

describe('durableWriteText', () => {
  it('performs the durable write sequence in order', async () => {
    const calls: string[] = [];
    const fileSystem: ConsoleV2DurableFileSystem = {
      ensureDirectory: async (directoryPath) =>
        calls.push(`ensure:${directoryPath}`),
      readTextIfExists: async () => undefined,
      writeText: async (filePath, text) =>
        calls.push(`write:${filePath}:${text}`),
      syncFile: async (filePath) => calls.push(`sync-file:${filePath}`),
      renameFile: async (fromPath, toPath) =>
        calls.push(`rename:${fromPath}:${toPath}`),
      syncDirectory: async (directoryPath) =>
        calls.push(`sync-directory:${directoryPath}`),
    };

    await durableWriteText(
      fileSystem,
      '/base/v2/UMINO-1/change-log.json',
      '{"ok":true}',
    );

    expect(calls).toEqual([
      'ensure:/base/v2/UMINO-1',
      'write:/base/v2/UMINO-1/change-log.json.tmp:{"ok":true}',
      'sync-file:/base/v2/UMINO-1/change-log.json.tmp',
      'rename:/base/v2/UMINO-1/change-log.json.tmp:/base/v2/UMINO-1/change-log.json',
      'sync-directory:/base/v2/UMINO-1',
    ]);
  });

  it('stops and propagates a sync failure', async () => {
    const calls: string[] = [];
    const syncError = new Error('sync failed');
    const fileSystem: ConsoleV2DurableFileSystem = {
      ensureDirectory: async (directoryPath) =>
        calls.push(`ensure:${directoryPath}`),
      readTextIfExists: async () => undefined,
      writeText: async (filePath) => calls.push(`write:${filePath}`),
      syncFile: async (filePath) => {
        calls.push(`sync-file:${filePath}`);
        throw syncError;
      },
      renameFile: async (fromPath, toPath) =>
        calls.push(`rename:${fromPath}:${toPath}`),
      syncDirectory: async (directoryPath) =>
        calls.push(`sync-directory:${directoryPath}`),
    };

    await expect(
      durableWriteText(fileSystem, '/base/change-log.json', '{}'),
    ).rejects.toBe(syncError);
    expect(calls).toEqual([
      'ensure:/base',
      'write:/base/change-log.json.tmp',
      'sync-file:/base/change-log.json.tmp',
    ]);
  });
});
