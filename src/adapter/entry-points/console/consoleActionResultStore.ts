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

export const isPendingIntent = (
  record: Pick<ConsoleActionRecord, 'body'>,
): boolean =>
  (record.body.ok === false && record.body.issueCreated === true) ||
  (!('issueUrl' in record.body) &&
    (record.body.issueCreationPending === true ||
      record.body.issueCreated === false));

type ActionResultsFileCache = {
  filePath: string;
  identity: string;
  parsed: unknown;
  parseError: unknown;
};

let actionResultsFileCache: ActionResultsFileCache | null = null;

const actionResultsFileIdentity = (filePath: string): string => {
  const stats = fs.statSync(filePath, { bigint: true });
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
};

const logActionResultsFileError = (error: unknown): void => {
  const errorCode =
    error !== null && typeof error === 'object' && 'code' in error
      ? error.code
      : null;
  if (errorCode !== 'ENOENT' && errorCode !== 'ENOTDIR') {
    console.error(
      '[consoleActionResultStore] failed to inspect action results',
      error,
    );
  }
};

const cacheWrittenActionResults = (
  filePath: string,
  temporaryFileIdentity: string | null,
  contents: string,
): void => {
  actionResultsFileCache = null;
  try {
    const identity = actionResultsFileIdentity(filePath);
    if (
      temporaryFileIdentity?.split(':').slice(0, 4).join(':') !==
      identity.split(':').slice(0, 4).join(':')
    )
      return;
    const parsed: unknown = JSON.parse(contents);
    actionResultsFileCache = { filePath, identity, parsed, parseError: null };
  } catch (error) {
    logActionResultsFileError(error);
    actionResultsFileCache = null;
  }
};

const optionalActionResultsFileIdentity = (filePath: string): string | null => {
  try {
    return actionResultsFileIdentity(filePath);
  } catch (error) {
    logActionResultsFileError(error);
    return null;
  }
};

const readActionResultsFile = (consoleDataOutputDir: string): unknown => {
  const filePath = actionResultsFilePath(consoleDataOutputDir);
  let identity: string | null = null;
  try {
    identity = actionResultsFileIdentity(filePath);
  } catch (error) {
    logActionResultsFileError(error);
    actionResultsFileCache = null;
  }
  if (
    identity !== null &&
    actionResultsFileCache?.filePath === filePath &&
    actionResultsFileCache.identity === identity
  ) {
    if (actionResultsFileCache.parseError !== null) {
      console.error(
        '[consoleActionResultStore] failed to parse action results',
        actionResultsFileCache.parseError,
      );
    }
    return actionResultsFileCache.parsed;
  }
  actionResultsFileCache = null;
  let contents: string;
  try {
    contents = fs.readFileSync(filePath, 'utf-8');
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
    if (identity !== null) {
      actionResultsFileCache = { filePath, identity, parsed, parseError: null };
    }
    return parsed;
  } catch (error) {
    if (identity !== null) {
      actionResultsFileCache = {
        filePath,
        identity,
        parsed: null,
        parseError: error,
      };
    }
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
      records[actionId] = { ...value, body: { ...value.body } };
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

export const readConsoleActionRecordById = (
  consoleDataOutputDir: string,
  actionId: string,
  nowMs: number,
): ConsoleActionRecord | null => {
  const parsed = readActionResultsFile(consoleDataOutputDir);
  if (parsed === null) return null;
  if (!isRecord(parsed)) {
    console.error(
      '[consoleActionResultStore] action results must be an object',
    );
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(parsed, actionId)) return null;
  const value = parsed[actionId];
  if (!isConsoleActionRecord(value)) {
    console.error(
      '[consoleActionResultStore] action result has an invalid shape',
      { actionId },
    );
    return null;
  }
  return isRetainedRecord(value, nowMs)
    ? { ...value, body: { ...value.body } }
    : null;
};

export const readRawConsoleActionRecords = (
  consoleDataOutputDir: string,
): Record<string, ConsoleActionRecord> => {
  const parsed = readActionResultsFile(consoleDataOutputDir);
  if (!isRecord(parsed)) return {};
  const records: Record<string, ConsoleActionRecord> = {};
  for (const [actionId, value] of Object.entries(parsed)) {
    if (isConsoleActionRecord(value))
      records[actionId] = { ...value, body: { ...value.body } };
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
    const contents = JSON.stringify(retained);
    fs.writeFileSync(temporaryFilePath, contents);
    const temporaryFileIdentity =
      optionalActionResultsFileIdentity(temporaryFilePath);
    fs.renameSync(temporaryFilePath, filePath);
    cacheWrittenActionResults(filePath, temporaryFileIdentity, contents);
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
    const contents = JSON.stringify(retained);
    fs.writeFileSync(temporaryFilePath, contents);
    const temporaryFileIdentity =
      optionalActionResultsFileIdentity(temporaryFilePath);
    fs.renameSync(temporaryFilePath, filePath);
    cacheWrittenActionResults(filePath, temporaryFileIdentity, contents);
    return true;
  } catch (error) {
    console.error(
      '[consoleActionResultStore] failed to delete action result',
      error,
    );
    return false;
  }
};
