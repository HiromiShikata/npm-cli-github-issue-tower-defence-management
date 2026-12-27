import { appendFile, mkdir, open, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  type StatusTransitionRecord,
  statusTransitionRecordKeyOf,
} from '../../domain/entities/StatusTransition';
import type { StatusTransitionLog } from '../../domain/usecases/adapter-interfaces/StatusTransitionLog';

const LOCK_ACQUISITION_ATTEMPT_LIMIT = 400;
const LOCK_RETRY_DELAY_MILLISECONDS = 25;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const parseStatusTransitionRecordLine = (
  line: string,
): StatusTransitionRecord => {
  const value: unknown = JSON.parse(line);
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
      await sleep(LOCK_RETRY_DELAY_MILLISECONDS);
    }
  }
  throw new Error(
    `Could not acquire the status transition log lock ${lockFilePath} after ${LOCK_ACQUISITION_ATTEMPT_LIMIT} attempts`,
  );
};

export class NodeFileStatusTransitionLog implements StatusTransitionLog {
  constructor(private readonly filePath: string) {}

  readAll = async (): Promise<StatusTransitionRecord[]> => {
    let content: string;
    try {
      content = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (isMissingFileError(error)) {
        return [];
      }
      throw error;
    }
    return content
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map(parseStatusTransitionRecordLine);
  };

  append = async (records: StatusTransitionRecord[]): Promise<void> => {
    if (records.length === 0) {
      return;
    }
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const lockFilePath = `${this.filePath}.lock`;
    await acquireLock(lockFilePath);
    try {
      const storedKeys = new Set(
        (await this.readAll()).map(statusTransitionRecordKeyOf),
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
      await appendFile(
        this.filePath,
        newRecords.map((record) => `${JSON.stringify(record)}\n`).join(''),
        'utf8',
      );
    } finally {
      await rm(lockFilePath, { force: true });
    }
  };
}
