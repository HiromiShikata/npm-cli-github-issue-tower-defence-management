import path from 'node:path';

export const CONSOLE_V2_DIRECTORY_NAME = 'v2';
export const CHANGE_LOG_FILE_NAME = 'change-log.json';
export const OPERATION_LEDGER_FILE_NAME = 'operation-ledger.json';
export const PROJECT_ITEM_RECORD_FILE_NAME = 'project-items.json';
export const STORY_RECORD_FILE_NAME = 'stories.json';
export const PROJECT_RECORD_FILE_NAME = 'project.json';

export class ConsoleV2InvalidProjectCodeError extends Error {
  readonly projectCode: string;

  constructor(projectCode: string) {
    super(`Invalid console V2 project code: ${projectCode}`);
    this.name = 'ConsoleV2InvalidProjectCodeError';
    this.projectCode = projectCode;
  }
}

export const consoleV2ProjectDirectoryPath = (
  baseDirectory: string,
  projectCode: string,
): string => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(projectCode)) {
    throw new ConsoleV2InvalidProjectCodeError(projectCode);
  }
  return path.join(baseDirectory, CONSOLE_V2_DIRECTORY_NAME, projectCode);
};
