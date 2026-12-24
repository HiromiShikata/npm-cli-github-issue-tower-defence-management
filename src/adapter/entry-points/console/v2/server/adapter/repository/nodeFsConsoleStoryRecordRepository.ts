import path from 'node:path';
import type { ConsoleStoryRecordRepository } from '../../usecase/adapter-interface/consoleStoryRecordRepository';
import type { ConsoleV2DurableFileSystem } from './consoleV2DurableFileSystem';
import { durableWriteText } from './consoleV2DurableFileSystem';
import {
  consoleV2ProjectDirectoryPath,
  STORY_RECORD_FILE_NAME,
} from './consoleV2ProjectStorePath';
import {
  ConsoleV2StoredRecordError,
  isConsoleStoryList,
  parseStoredRecordJson,
} from './consoleV2StoredRecord';

export const createNodeFsConsoleStoryRecordRepository = (input: {
  baseDirectory: string;
  fileSystem: ConsoleV2DurableFileSystem;
}): ConsoleStoryRecordRepository => ({
  load: async (projectCode) => {
    const filePath = path.join(
      consoleV2ProjectDirectoryPath(input.baseDirectory, projectCode),
      STORY_RECORD_FILE_NAME,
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
    if (!isConsoleStoryList(value))
      throw new ConsoleV2StoredRecordError(filePath);
    return value;
  },
  save: async (projectCode, stories) => {
    const filePath = path.join(
      consoleV2ProjectDirectoryPath(input.baseDirectory, projectCode),
      STORY_RECORD_FILE_NAME,
    );
    await durableWriteText(input.fileSystem, filePath, JSON.stringify(stories));
  },
});
