import { open, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import type { ConsoleV2DurableFileSystem } from './consoleV2DurableFileSystem';

export const createNodeFsConsoleDurableFileSystem =
  (): ConsoleV2DurableFileSystem => ({
    ensureDirectory: async (directoryPath) => {
      await mkdir(directoryPath, { recursive: true });
    },
    readTextIfExists: async (filePath) => {
      try {
        return await readFile(filePath, 'utf8');
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'ENOENT'
        ) {
          return undefined;
        }
        throw error;
      }
    },
    writeText: async (filePath, text) => {
      await writeFile(filePath, text, 'utf8');
    },
    syncFile: async (filePath) => {
      const handle = await open(filePath, 'r');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    },
    renameFile: async (fromPath, toPath) => {
      await rename(fromPath, toPath);
    },
    syncDirectory: async (directoryPath) => {
      const handle = await open(directoryPath, 'r');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    },
  });
