import * as fs from 'fs';
import * as path from 'path';

export const ACTION_RESULTS_FILE_NAME = '.console-action-results.json';
export const ACTION_RESULT_RETENTION_MS = 24 * 60 * 60 * 1000;
export const ACTION_RESULT_LIMIT = 1000;
export const CREATED_ISSUE_LISTING_MARGIN_MS = 600_000;
export const HELD_ACTION_CLOCK_STEP_TOLERANCE_MS = 60 * 60 * 1000;

export const createdIssueListingNotBeforeMsOf = (
  priorRecordedAtMs: number | null,
  requestedAtMs: number,
  requestedEnqueuedAgeMs: unknown,
): number => {
  const recordBoundMs =
    (priorRecordedAtMs ?? requestedAtMs - ACTION_RESULT_RETENTION_MS) -
    CREATED_ISSUE_LISTING_MARGIN_MS;
  if (
    typeof requestedEnqueuedAgeMs !== 'number' ||
    !Number.isFinite(requestedEnqueuedAgeMs) ||
    requestedEnqueuedAgeMs < 0
  ) {
    return recordBoundMs;
  }
  return Math.min(
    recordBoundMs,
    requestedAtMs -
      requestedEnqueuedAgeMs -
      HELD_ACTION_CLOCK_STEP_TOLERANCE_MS,
  );
};

export type ConsoleActionRecord = {
  recordedAtMs: number;
  statusCode: number;
  body: Record<string, unknown>;
};

const actionResultsFilePath = (consoleDataOutputDir: string): string =>
  path.join(consoleDataOutputDir, ACTION_RESULTS_FILE_NAME);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isConsoleActionRecord = (value: unknown): value is ConsoleActionRecord =>
  isRecord(value) &&
  typeof value.recordedAtMs === 'number' &&
  Number.isFinite(value.recordedAtMs) &&
  typeof value.statusCode === 'number' &&
  Number.isInteger(value.statusCode) &&
  isRecord(value.body);

const isPendingIntent = (record: ConsoleActionRecord): boolean =>
  (record.body.ok === false && record.body.issueCreated === true) ||
  (!('issueUrl' in record.body) &&
    (record.body.issueCreationPending === true ||
      record.body.issueCreated === false));

const readActionResultsFile = (consoleDataOutputDir: string): unknown => {
  let contents: string;
  try {
    contents = fs.readFileSync(
      actionResultsFilePath(consoleDataOutputDir),
      'utf-8',
    );
  } catch (error) {
    const errorCode =
      error !== null && typeof error === 'object' && 'code' in error
        ? error.code
        : null;
    if (errorCode === 'ENOENT' || errorCode === 'ENOTDIR') return null;
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(contents);
    return parsed;
  } catch (error) {
    console.error(
      '[consoleActionResultStore] failed to parse action results',
      error,
    );
    return null;
  }
};

export const readConsoleActionRecords = (
  consoleDataOutputDir: string,
  nowMs: number,
): Record<string, ConsoleActionRecord> => {
  const parsed = readActionResultsFile(consoleDataOutputDir);
  if (parsed === null) return {};
  if (!isRecord(parsed)) {
    console.error(
      '[consoleActionResultStore] action results must be an object',
    );
    return {};
  }
  const records: Record<string, ConsoleActionRecord> = {};
  for (const [actionId, value] of Object.entries(parsed)) {
    if (!isConsoleActionRecord(value)) {
      console.error(
        '[consoleActionResultStore] action result has an invalid shape',
        { actionId },
      );
      continue;
    }
    if (
      isPendingIntent(value) ||
      nowMs - value.recordedAtMs <= ACTION_RESULT_RETENTION_MS
    ) {
      records[actionId] = value;
    }
  }
  return records;
};

const isRetainedRecord = (
  record: ConsoleActionRecord,
  nowMs: number,
): boolean =>
  isPendingIntent(record) ||
  nowMs - record.recordedAtMs <= ACTION_RESULT_RETENTION_MS;

export const readRawConsoleActionRecords = (
  consoleDataOutputDir: string,
): Record<string, ConsoleActionRecord> => {
  const parsed = readActionResultsFile(consoleDataOutputDir);
  if (!isRecord(parsed)) return {};
  const records: Record<string, ConsoleActionRecord> = {};
  for (const [actionId, value] of Object.entries(parsed)) {
    if (isConsoleActionRecord(value)) records[actionId] = value;
  }
  return records;
};

export const writeConsoleActionRecord = (
  consoleDataOutputDir: string,
  actionId: string,
  record: ConsoleActionRecord,
  nowMs: number,
): boolean => {
  const records = readConsoleActionRecords(consoleDataOutputDir, nowMs);
  records[actionId] = record;
  const entries = Object.entries(records)
    .filter(
      ([, value]) =>
        isPendingIntent(value) ||
        nowMs - value.recordedAtMs <= ACTION_RESULT_RETENTION_MS,
    )
    .sort(([, first], [, second]) => {
      const firstPending = isPendingIntent(first);
      const secondPending = isPendingIntent(second);
      if (firstPending !== secondPending) return firstPending ? 1 : -1;
      return first.recordedAtMs - second.recordedAtMs;
    })
    .slice(-ACTION_RESULT_LIMIT);
  const retained = Object.fromEntries(entries);
  const filePath = actionResultsFilePath(consoleDataOutputDir);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temporaryFilePath = `${filePath}.tmp`;
    fs.writeFileSync(temporaryFilePath, JSON.stringify(retained));
    fs.renameSync(temporaryFilePath, filePath);
    return true;
  } catch (error) {
    console.error(
      '[consoleActionResultStore] failed to write action results',
      error,
    );
    return false;
  }
};

export const deleteConsoleActionRecord = (
  consoleDataOutputDir: string,
  actionId: string,
  nowMs: number,
): boolean => {
  const records = readRawConsoleActionRecords(consoleDataOutputDir);
  if (!(actionId in records)) return true;
  delete records[actionId];
  const retained = Object.fromEntries(
    Object.entries(records).filter(([, value]) =>
      isRetainedRecord(value, nowMs),
    ),
  );
  const filePath = actionResultsFilePath(consoleDataOutputDir);
  try {
    const temporaryFilePath = `${filePath}.tmp`;
    fs.writeFileSync(temporaryFilePath, JSON.stringify(retained));
    fs.renameSync(temporaryFilePath, filePath);
    return true;
  } catch (error) {
    console.error(
      '[consoleActionResultStore] failed to delete action result',
      error,
    );
    return false;
  }
};
