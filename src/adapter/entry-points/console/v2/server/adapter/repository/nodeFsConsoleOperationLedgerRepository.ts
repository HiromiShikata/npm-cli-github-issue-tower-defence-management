import path from 'node:path';
import type { ConsoleOperationLedgerRepository } from '../../usecase/adapter-interface/consoleOperationLedgerRepository';
import type { ConsoleV2DurableFileSystem } from './consoleV2DurableFileSystem';
import { durableWriteText } from './consoleV2DurableFileSystem';
import {
  consoleV2ProjectDirectoryPath,
  OPERATION_LEDGER_FILE_NAME,
} from './consoleV2ProjectStorePath';
import {
  ConsoleV2StoredRecordError,
  isConsoleOperationLedger,
  parseStoredRecordJson,
} from './consoleV2StoredRecord';

export const createNodeFsConsoleOperationLedgerRepository = (input: {
  baseDirectory: string;
  fileSystem: ConsoleV2DurableFileSystem;
}): ConsoleOperationLedgerRepository => ({
  load: async (projectCode) => {
    const filePath = path.join(
      consoleV2ProjectDirectoryPath(input.baseDirectory, projectCode),
      OPERATION_LEDGER_FILE_NAME,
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
    if (text === undefined) return { entries: [] };
    const value = parseStoredRecordJson(filePath, text);
    if (!isConsoleOperationLedger(value)) {
      throw new ConsoleV2StoredRecordError(filePath);
    }
    return value;
  },
  save: async (projectCode, ledger) => {
    const filePath = path.join(
      consoleV2ProjectDirectoryPath(input.baseDirectory, projectCode),
      OPERATION_LEDGER_FILE_NAME,
    );
    await durableWriteText(input.fileSystem, filePath, JSON.stringify(ledger));
  },
});
