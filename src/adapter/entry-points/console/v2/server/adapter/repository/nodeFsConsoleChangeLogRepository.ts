import path from 'node:path';
import type { ConsoleChangeLogRepository } from '../../usecase/adapter-interface/consoleChangeLogRepository';
import type { ConsoleV2DurableFileSystem } from './consoleV2DurableFileSystem';
import { durableWriteText } from './consoleV2DurableFileSystem';
import {
  CHANGE_LOG_FILE_NAME,
  consoleV2ProjectDirectoryPath,
} from './consoleV2ProjectStorePath';
import {
  ConsoleV2StoredRecordError,
  isConsoleChangeLog,
  parseStoredRecordJson,
} from './consoleV2StoredRecord';

export const createNodeFsConsoleChangeLogRepository = (input: {
  baseDirectory: string;
  fileSystem: ConsoleV2DurableFileSystem;
}): ConsoleChangeLogRepository => ({
  load: async (projectCode) => {
    const filePath = path.join(
      consoleV2ProjectDirectoryPath(input.baseDirectory, projectCode),
      CHANGE_LOG_FILE_NAME,
    );
    let text: string | undefined;
    try {
      text = await input.fileSystem.readTextIfExists(filePath);
    } catch (error) {
      if (!(
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      )) {
        throw error;
      }
    }
    if (text === undefined) return undefined;
    const value = parseStoredRecordJson(filePath, text);
    if (!isConsoleChangeLog(value) || value.projectCode !== projectCode) {
      throw new ConsoleV2StoredRecordError(filePath);
    }
    return value;
  },
  save: async (log) => {
    const filePath = path.join(
      consoleV2ProjectDirectoryPath(input.baseDirectory, log.projectCode),
      CHANGE_LOG_FILE_NAME,
    );
    await durableWriteText(input.fileSystem, filePath, JSON.stringify(log));
  },
});
