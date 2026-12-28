import {
  appendFile,
  mkdir,
  open,
  readFile,
  rm,
  stat,
  truncate,
} from 'node:fs/promises';
import type { Stats } from 'node:fs';
import path from 'node:path';
import {
  type StatusTransitionRecord,
  statusTransitionRecordKeyOf,
} from '../../domain/entities/StatusTransition';
import type { StatusTransitionLog } from '../../domain/usecases/adapter-interfaces/StatusTransitionLog';

const LOCK_ACQUISITION_ATTEMPT_LIMIT = 400;
const LOCK_RETRY_DELAY_MILLISECONDS = 25;
const STALE_LOCK_AGE_MILLISECONDS = 60 * 1000;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const errorMessageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const toStatusTransitionRecord = (
  value: unknown,
  line: string,
): StatusTransitionRecord => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('issueUrl' in value) ||
    !('fromStatus' in value) ||
    !('toStatus' in value) ||
    !('transitionedAt' in value) ||
    typeof value.issueUrl !== 'string' ||
    typeof value.fromStatus !== 'string' ||
    typeof value.toStatus !== 'string' ||
    typeof value.transitionedAt !== 'string'
  ) {
    throw new Error(`Invalid status transition record line: ${line}`);
  }
  return {
    issueUrl: value.issueUrl,
    fromStatus: value.fromStatus,
    toStatus: value.toStatus,
    transitionedAt: value.transitionedAt,
  };
};

const parseStatusTransitionRecords = (
  filePath: string,
  content: string,
): StatusTransitionRecord[] => {
  const lines = content.split('\n');
  const records: StatusTransitionRecord[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') {
      continue;
    }
    const location = `at line ${index + 1} of ${filePath}`;
    const isUnterminatedFinalLine =
      index === lines.length - 1 && !content.endsWith('\n');
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      if (isUnterminatedFinalLine) {
        console.error(
          `[NodeFileStatusTransitionLog] Skipped torn final line ${location}: ${errorMessageOf(error)}`,
        );
        continue;
      }
      throw new Error(
        `Invalid status transition record ${location}: ${errorMessageOf(error)}`,
        { cause: error },
      );
    }
    records.push(toStatusTransitionRecord(value, line));
  }
  return records;
};

const isMissingFileError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 'ENOENT';

const isLockHeldError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 'EEXIST';

const readContentOrEmpty = async (filePath: string): Promise<string> => {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if (isMissingFileError(error)) {
      return '';
    }
    throw error;
  }
};

const isJsonText = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

const prepareAppendPosition = async (
  filePath: string,
  existingContent: string,
): Promise<string> => {
  if (existingContent === '' || existingContent.endsWith('\n')) {
    return '';
  }
  const unterminatedLine = existingContent.slice(
    existingContent.lastIndexOf('\n') + 1,
  );
  if (isJsonText(unterminatedLine)) {
    return '\n';
  }
  await truncate(
    filePath,
    Buffer.byteLength(
      existingContent.slice(
        0,
        existingContent.length - unterminatedLine.length,
      ),
      'utf8',
    ),
  );
  return '';
};

const removeLockIfStale = async (lockFilePath: string): Promise<void> => {
  let lockStat: Stats;
  try {
    lockStat = await stat(lockFilePath);
  } catch (error) {
    if (isMissingFileError(error)) {
      return;
    }
    throw error;
  }
  if (Date.now() - lockStat.mtimeMs <= STALE_LOCK_AGE_MILLISECONDS) {
    return;
  }
  await rm(lockFilePath, { force: true });
};

const acquireLock = async (lockFilePath: string): Promise<void> => {
  for (let attempt = 1; attempt <= LOCK_ACQUISITION_ATTEMPT_LIMIT; attempt++) {
    try {
      const handle = await open(lockFilePath, 'wx');
      await handle.close();
      return;
    } catch (error) {
      if (!isLockHeldError(error)) {
        throw error;
      }
      await removeLockIfStale(lockFilePath);
      await sleep(LOCK_RETRY_DELAY_MILLISECONDS);
    }
  }
  throw new Error(
    `Could not acquire the status transition log lock ${lockFilePath} after ${LOCK_ACQUISITION_ATTEMPT_LIMIT} attempts`,
  );
};

export class NodeFileStatusTransitionLog implements StatusTransitionLog {
  constructor(private readonly filePath: string) {}

  readAll = async (): Promise<StatusTransitionRecord[]> =>
    parseStatusTransitionRecords(
      this.filePath,
      await readContentOrEmpty(this.filePath),
    );

  append = async (records: StatusTransitionRecord[]): Promise<void> => {
    if (records.length === 0) {
      return;
    }
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const lockFilePath = `${this.filePath}.lock`;
    await acquireLock(lockFilePath);
    try {
      const existingContent = await readContentOrEmpty(this.filePath);
      const storedKeys = new Set(
        parseStatusTransitionRecords(this.filePath, existingContent).map(
          statusTransitionRecordKeyOf,
        ),
      );
      const newRecords: StatusTransitionRecord[] = [];
      for (const record of records) {
        const key = statusTransitionRecordKeyOf(record);
        if (storedKeys.has(key)) {
          continue;
        }
        storedKeys.add(key);
        newRecords.push(record);
      }
      if (newRecords.length === 0) {
        return;
      }
      const separator = await prepareAppendPosition(
        this.filePath,
        existingContent,
      );
      await appendFile(
        this.filePath,
        separator +
          newRecords.map((record) => `${JSON.stringify(record)}\n`).join(''),
        'utf8',
      );
    } finally {
      await rm(lockFilePath, { force: true });
    }
  };
}
