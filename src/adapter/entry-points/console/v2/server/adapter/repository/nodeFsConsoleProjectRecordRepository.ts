import path from 'node:path';
import type { ConsoleProjectRecordRepository } from '../../usecase/adapter-interface/consoleProjectRecordRepository';
import type { ConsoleV2DurableFileSystem } from './consoleV2DurableFileSystem';
import { durableWriteText } from './consoleV2DurableFileSystem';
import {
  consoleV2ProjectDirectoryPath,
  PROJECT_RECORD_FILE_NAME,
} from './consoleV2ProjectStorePath';
import {
  ConsoleV2StoredRecordError,
  isConsoleProject,
  parseStoredRecordJson,
} from './consoleV2StoredRecord';

export const createNodeFsConsoleProjectRecordRepository = (input: {
  baseDirectory: string;
  fileSystem: ConsoleV2DurableFileSystem;
}): ConsoleProjectRecordRepository => ({
  load: async (projectCode) => {
    const filePath = path.join(
      consoleV2ProjectDirectoryPath(input.baseDirectory, projectCode),
      PROJECT_RECORD_FILE_NAME,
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
      ))
        throw error;
    }
    if (text === undefined) return undefined;
    const value = parseStoredRecordJson(filePath, text);
    if (!isConsoleProject(value))
      throw new ConsoleV2StoredRecordError(filePath);
    return value;
  },
  save: async (projectCode, project) => {
    const filePath = path.join(
      consoleV2ProjectDirectoryPath(input.baseDirectory, projectCode),
      PROJECT_RECORD_FILE_NAME,
    );
    await durableWriteText(input.fileSystem, filePath, JSON.stringify(project));
  },
});
