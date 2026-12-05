import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export const LIVE_SESSION_OAUTH_TOKEN_BY_SESSION_FILE_NAME =
  'live-session-oauth-token-by-session.json';

const MAX_RECORD_AGE_SECONDS = 604800;
const FINGERPRINT_PATTERN = /^[0-9a-f]{16}$/;
const TOKEN_FINGERPRINT_SALT =
  'tdpm-previous-dispatch-oauth-token-fingerprint-v1';

type PreviousDispatchRecord = {
  tokenFingerprint: string;
  selectedAtEpochSeconds: number;
  lastDispatchEndedAtEpochSeconds?: number | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPreviousDispatchRecord = (
  value: unknown,
): value is PreviousDispatchRecord =>
  isRecord(value) &&
  typeof value.tokenFingerprint === 'string' &&
  FINGERPRINT_PATTERN.test(value.tokenFingerprint) &&
  typeof value.selectedAtEpochSeconds === 'number' &&
  Number.isFinite(value.selectedAtEpochSeconds) &&
  (value.lastDispatchEndedAtEpochSeconds === undefined ||
    value.lastDispatchEndedAtEpochSeconds === null ||
    (typeof value.lastDispatchEndedAtEpochSeconds === 'number' &&
      Number.isFinite(value.lastDispatchEndedAtEpochSeconds)));

const errorCodeOf = (error: unknown): string | null =>
  isRecord(error) && typeof error.code === 'string' ? error.code : null;

const errorMessageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const readAllRecords = (
  recordPath: string,
): {
  records: Record<string, PreviousDispatchRecord>;
  diagnostic: string | null;
} => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT')
      return { records: {}, diagnostic: null };
    return {
      records: {},
      diagnostic: `Could not read previous-dispatch-token record ${recordPath}: ${errorMessageOf(error)}`,
    };
  }
  if (!isRecord(parsed)) {
    return {
      records: {},
      diagnostic: `Invalid previous dispatch record ${recordPath}.`,
    };
  }
  const records: Record<string, PreviousDispatchRecord> = {};
  for (const [sessionName, value] of Object.entries(parsed)) {
    if (!isPreviousDispatchRecord(value)) {
      return {
        records: {},
        diagnostic: `Invalid previous dispatch record ${recordPath}.`,
      };
    }
    records[sessionName] = {
      tokenFingerprint: value.tokenFingerprint,
      selectedAtEpochSeconds: value.selectedAtEpochSeconds,
      ...(value.lastDispatchEndedAtEpochSeconds === undefined
        ? {}
        : {
            lastDispatchEndedAtEpochSeconds:
              value.lastDispatchEndedAtEpochSeconds,
          }),
    };
  }
  return { records, diagnostic: null };
};

const writeRecordsAtomically = (
  recordPath: string,
  records: Record<string, PreviousDispatchRecord>,
): string | null => {
  const temporaryPath = `${recordPath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(records));
    fs.renameSync(temporaryPath, recordPath);
    return null;
  } catch (error) {
    try {
      fs.unlinkSync(temporaryPath);
    } catch {}
    return `Could not write previous-dispatch-token record ${recordPath}: ${errorMessageOf(error)}`;
  }
};

const pruneRecords = (
  records: Record<string, PreviousDispatchRecord>,
  nowEpochSeconds: number,
): Record<string, PreviousDispatchRecord> =>
  Object.fromEntries(
    Object.entries(records).filter(
      ([, record]) =>
        nowEpochSeconds - record.selectedAtEpochSeconds <=
        MAX_RECORD_AGE_SECONDS,
    ),
  );

export const previousDispatchRecordPathOf = (cacheDirectory: string): string =>
  path.join(cacheDirectory, LIVE_SESSION_OAUTH_TOKEN_BY_SESSION_FILE_NAME);

export const tokenFingerprintOf = (token: string): string =>
  crypto
    .scryptSync(token, TOKEN_FINGERPRINT_SALT, 8, { N: 4096 })
    .toString('hex');

export const readPreviousDispatchRecord = (
  recordPath: string,
  sessionName: string,
): {
  tokenFingerprint: string | null;
  lastDispatchEndedAtEpochSeconds: number | null;
  diagnostic: string | null;
} => {
  const result = readAllRecords(recordPath);
  if (result.diagnostic !== null) {
    return {
      tokenFingerprint: null,
      lastDispatchEndedAtEpochSeconds: null,
      diagnostic: result.diagnostic,
    };
  }
  const record = result.records[sessionName];
  return {
    tokenFingerprint: record?.tokenFingerprint ?? null,
    lastDispatchEndedAtEpochSeconds:
      record?.lastDispatchEndedAtEpochSeconds ?? null,
    diagnostic: null,
  };
};

export const writeSelectedTokenFingerprint = (
  recordPath: string,
  sessionName: string,
  tokenFingerprint: string,
  nowEpochSeconds: number,
): string | null => {
  const result = readAllRecords(recordPath);
  const records = pruneRecords(
    result.diagnostic === null ? result.records : {},
    nowEpochSeconds,
  );
  records[sessionName] = {
    tokenFingerprint,
    selectedAtEpochSeconds: nowEpochSeconds,
    lastDispatchEndedAtEpochSeconds: null,
  };
  return writeRecordsAtomically(recordPath, records);
};

export const recordDispatchEnd = (
  recordPath: string,
  sessionName: string,
  nowEpochSeconds: number,
): string | null => {
  const result = readAllRecords(recordPath);
  if (result.diagnostic !== null) return result.diagnostic;
  const records = pruneRecords(result.records, nowEpochSeconds);
  const record = records[sessionName];
  if (record === undefined) {
    return `No token selection is recorded for session name ${sessionName}.`;
  }
  records[sessionName] = {
    ...record,
    lastDispatchEndedAtEpochSeconds: nowEpochSeconds,
  };
  return writeRecordsAtomically(recordPath, records);
};
