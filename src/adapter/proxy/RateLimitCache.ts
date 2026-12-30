import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { tdpmCacheDirectory } from '../repositories/localStorageCacheDirectory';

export interface ModelWeeklyLimit {
  rejected: boolean;
  resetsAt: number;
}

export interface RateLimitSnapshot {
  fiveHourUtilization: number;
  fiveHourReset: number;
  sevenDayUtilization: number;
  sevenDayReset: number;
  blocked: boolean;
  rejected: boolean;
  unifiedRejected: boolean;
  fiveHourRejected: boolean;
  fiveHourRejectedUntilEpoch?: number;
  sevenDayRejected: boolean;
  unifiedStatus: string | null;
  overageDisabledReason: string | null;
  modelWeeklyLimits: Record<string, ModelWeeklyLimit>;
  lastUpdatedEpoch: number;
  blockedUntilEpoch: number;
  rateLimitBlockedUntilEpoch?: number;
  subscriptionDisabled: boolean;
}

export const PROXY_PORT = 8787;

export const FABLE_LIMIT_TYPE = 'seven_day_fable';

const HASH_ALGORITHM = 'sha256';

export const HEADERLESS_429_DEFAULT_COOLDOWN_SECONDS = 90;

export const HEADERLESS_429_MAX_COOLDOWN_SECONDS = 600;

export const PERMISSION_DISABLED_COOLDOWN_SECONDS = 3600;

export const AUTH_FAILURE_COOLDOWN_SECONDS = 86400;

const FIVE_HOUR_STATUS_HEADER = 'anthropic-ratelimit-unified-5h-status';

const SEVEN_DAY_STATUS_HEADER = 'anthropic-ratelimit-unified-7d-status';

const SEVEN_DAY_RESET_HEADER = 'anthropic-ratelimit-unified-7d-reset';

export const cacheDir = (): string =>
  path.join(tdpmCacheDirectory(), 'ratelimit');

export const hashToken = (token: string): string =>
  crypto.createHash(HASH_ALGORITHM).update(token).digest('hex');

export const cachePathForToken = (
  token: string,
  baseDir: string = cacheDir(),
): string => path.join(baseDir, `${hashToken(token)}.json`);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readPayload = (filePath: string): Record<string, unknown> => {
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const writeJsonFileAtomically = (
  filePath: string,
  payload: Record<string, unknown>,
): void => {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(payload));
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(temporaryPath);
    } catch (cleanupError) {
      console.error(
        `Failed to remove temporary file ${temporaryPath} after atomic write failure:`,
        cleanupError,
      );
    }
    throw error;
  }
};

const readModelWeeklyLimits = (
  payload: Record<string, unknown>,
): Record<string, ModelWeeklyLimit> => {
  const stored = payload.modelWeeklyLimits;
  const result: Record<string, ModelWeeklyLimit> = {};
  if (!isRecord(stored)) return result;
  for (const [limitType, value] of Object.entries(stored)) {
    if (!isRecord(value)) continue;
    const rejected = value.rejected;
    const resetsAt = value.resetsAt;
    if (typeof rejected === 'boolean' && typeof resetsAt === 'number') {
      result[limitType] = { rejected, resetsAt };
    }
  }
  return result;
};

const readSubscriptionDisabledEpoch = (
  payload: Record<string, unknown>,
): { subscriptionDisabledEpoch: number } | Record<string, never> => {
  const stored = payload.subscriptionDisabledEpoch;
  if (typeof stored === 'number') {
    return { subscriptionDisabledEpoch: stored };
  }
  return {};
};

const readAuthFailureBlockedUntilEpoch = (
  payload: Record<string, unknown>,
): { authFailureBlockedUntilEpoch: number } | Record<string, never> => {
  const stored = payload.authFailureBlockedUntilEpoch;
  if (typeof stored === 'number') {
    return { authFailureBlockedUntilEpoch: stored };
  }
  return {};
};

const cooldownEndFromRetryAfter = (
  retryAfterSeconds: number | null,
  nowEpochSeconds: number,
): number => {
  const cooldownSeconds =
    retryAfterSeconds !== null && retryAfterSeconds > 0
      ? Math.min(retryAfterSeconds, HEADERLESS_429_MAX_COOLDOWN_SECONDS)
      : HEADERLESS_429_DEFAULT_COOLDOWN_SECONDS;
  return nowEpochSeconds + cooldownSeconds;
};

export const writeRateLimit = (
  token: string,
  headers: Record<string, string | string[] | undefined>,
  statusCode: number | null = null,
): void => {
  const pick = (key: string): string | undefined => {
    const value = headers[key];
    if (Array.isArray(value)) return value[0];
    return value;
  };
  const rateLimitHeaders: Record<string, string> = {};
  for (const key of Object.keys(headers)) {
    if (key.startsWith('anthropic-ratelimit-')) {
      const value = pick(key);
      if (value !== undefined) {
        rateLimitHeaders[key] = value;
      }
    }
  }
  const dir = cacheDir();
  const filePath = path.join(dir, `${hashToken(token)}.json`);
  if (Object.keys(rateLimitHeaders).length === 0) {
    if (statusCode === 401) {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const existing = readPayload(filePath);
      const authFailureBlockedUntilEpoch =
        Date.now() / 1000 + AUTH_FAILURE_COOLDOWN_SECONDS;
      writeJsonFileAtomically(filePath, {
        ...existing,
        authFailureBlockedUntilEpoch,
      });
      return;
    }
    if (statusCode !== 429) {
      return;
    }
    const existing = readPayload(filePath);
    const retryAfterRaw = pick('retry-after');
    const retryAfterSeconds =
      retryAfterRaw !== undefined && Number.isFinite(Number(retryAfterRaw))
        ? Number(retryAfterRaw)
        : null;
    const blockedUntilEpoch = cooldownEndFromRetryAfter(
      retryAfterSeconds,
      Date.now() / 1000,
    );
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const payload = {
      ...existing,
      blockedUntilEpoch,
    };
    writeJsonFileAtomically(filePath, payload);
    return;
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const existing = readPayload(filePath);
  const payload = {
    ...readSubscriptionDisabledEpoch(existing),
    ...readAuthFailureBlockedUntilEpoch(existing),
    ...(typeof existing.fiveHourRejectedUntilEpoch === 'number'
      ? { fiveHourRejectedUntilEpoch: existing.fiveHourRejectedUntilEpoch }
      : {}),
    ts: Date.now() / 1000,
    headers: rateLimitHeaders,
    modelWeeklyLimits: readModelWeeklyLimits(existing),
  };
  writeJsonFileAtomically(filePath, payload);
};

export const writeFiveHourRejection = (
  token: string,
  resetsAt: number,
  baseDir: string = cacheDir(),
): void => {
  if (!fs.existsSync(baseDir)) fs.mkdirSync(baseDir, { recursive: true });
  const filePath = cachePathForToken(token, baseDir);
  const existing = readPayload(filePath);
  const existingReset = existing.fiveHourRejectedUntilEpoch;
  writeJsonFileAtomically(filePath, {
    ...existing,
    fiveHourRejectedUntilEpoch: Math.max(
      typeof existingReset === 'number' ? existingReset : 0,
      resetsAt,
    ),
  });
};

const SEVEN_DAY_LIMIT_TYPE = 'seven_day';

export const writeModelRateLimit = (
  token: string,
  limits: Record<string, ModelWeeklyLimit>,
): void => {
  const limitTypes = Object.keys(limits);
  if (limitTypes.length === 0) return;
  const dir = cacheDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const filePath = path.join(dir, `${hashToken(token)}.json`);
  const existing = readPayload(filePath);
  const storedLimits = readModelWeeklyLimits(existing);
  const storedSevenDay = storedLimits[SEVEN_DAY_LIMIT_TYPE];
  const merged: Record<string, ModelWeeklyLimit> = {
    ...storedLimits,
    ...limits,
  };
  if (
    storedSevenDay?.rejected === true &&
    limits[SEVEN_DAY_LIMIT_TYPE]?.rejected !== true
  ) {
    merged[SEVEN_DAY_LIMIT_TYPE] = storedSevenDay;
  }
  const payload = {
    ...existing,
    modelWeeklyLimits: merged,
  };
  writeJsonFileAtomically(filePath, payload);
};

export const writeSevenDayRejection = (
  token: string,
  resetsAt: number,
  baseDir: string = cacheDir(),
): void => {
  if (!fs.existsSync(baseDir)) fs.mkdirSync(baseDir, { recursive: true });
  const filePath = cachePathForToken(token, baseDir);
  const existing = readPayload(filePath);
  const limits = readModelWeeklyLimits(existing);
  const existingSevenDay = limits[SEVEN_DAY_LIMIT_TYPE];
  const existingResetsAt =
    existingSevenDay?.rejected === true ? existingSevenDay.resetsAt : 0;
  writeJsonFileAtomically(filePath, {
    ...existing,
    modelWeeklyLimits: {
      ...limits,
      [SEVEN_DAY_LIMIT_TYPE]: {
        rejected: true,
        resetsAt: Math.max(existingResetsAt, resetsAt),
      },
    },
  });
};

export const isFableModel = (modelName: string | null): boolean =>
  (modelName ?? '').toLowerCase().includes('fable');

export interface SevenDayRejectionSignal {
  sevenDayRejected: boolean;
  sevenDayReset: number | null;
}

const pickHeaderValue = (
  headers: Record<string, string | string[] | undefined>,
  key: string,
): string | undefined => {
  const value = headers[key];
  return Array.isArray(value) ? value[0] : value;
};

export const parseSevenDayRejection = (
  headers: Record<string, string | string[] | undefined>,
): SevenDayRejectionSignal => {
  const status = pickHeaderValue(headers, SEVEN_DAY_STATUS_HEADER);
  const resetRaw = pickHeaderValue(headers, SEVEN_DAY_RESET_HEADER);
  const sevenDayReset =
    resetRaw !== undefined && Number.isFinite(Number(resetRaw))
      ? Number(resetRaw)
      : null;
  return {
    sevenDayRejected: status === 'rejected',
    sevenDayReset,
  };
};

export const writeFableRejection = (
  token: string,
  retryAfterSeconds: number | null,
  sevenDayReset: number | null = null,
): void => {
  const resetsAt =
    sevenDayReset !== null && sevenDayReset > 0
      ? sevenDayReset
      : cooldownEndFromRetryAfter(retryAfterSeconds, Date.now() / 1000);
  writeModelRateLimit(token, {
    [FABLE_LIMIT_TYPE]: { rejected: true, resetsAt },
  });
};

export const writeSubscriptionDisabled = (
  token: string,
  baseDir: string = cacheDir(),
): void => {
  const dir = baseDir;
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const filePath = path.join(dir, `${hashToken(token)}.json`);
  const existing = readPayload(filePath);
  const payload = {
    ...existing,
    subscriptionDisabledEpoch: Date.now() / 1000,
  };
  writeJsonFileAtomically(filePath, payload);
};

export const parseModelRateLimitsFromBody = (
  body: string,
): Record<string, ModelWeeklyLimit> => {
  const result: Record<string, ModelWeeklyLimit> = {};
  const matches = body.match(
    /\{[^{}]*"rateLimitType"[^{}]*\}|\{[^{}]*"resetsAt"[^{}]*"rateLimitType"[^{}]*\}/g,
  );
  if (matches === null) return result;
  for (const candidate of matches) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    const rateLimitType = parsed.rateLimitType;
    const status = parsed.status;
    const resetsAt = parsed.resetsAt;
    if (typeof rateLimitType !== 'string') continue;
    if (typeof status !== 'string') continue;
    if (typeof resetsAt !== 'number') continue;
    result[rateLimitType] = {
      rejected: status === 'rejected',
      resetsAt,
    };
  }
  return result;
};

export const readRateLimit = (
  token: string,
  baseDir: string = cacheDir(),
): RateLimitSnapshot | null => {
  const filePath = cachePathForToken(token, baseDir);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const headersUnknown = parsed.headers;
    const headers: Record<string, string> = {};
    if (isRecord(headersUnknown)) {
      for (const [key, value] of Object.entries(headersUnknown)) {
        if (typeof value === 'string') {
          headers[key] = value;
        }
      }
    }
    const num = (key: string): number => {
      const value = headers[key];
      if (typeof value !== 'string') return 0;
      const parsedValue = Number(value);
      return Number.isFinite(parsedValue) ? parsedValue : 0;
    };
    const status = headers['anthropic-ratelimit-unified-status'];
    const fiveHourStatus = headers[FIVE_HOUR_STATUS_HEADER];
    const sevenDayStatus = headers[SEVEN_DAY_STATUS_HEADER];
    const overageDisabledReason =
      headers['anthropic-ratelimit-unified-overage-disabled-reason'];
    const unifiedRejected = status === 'rejected';
    const storedFiveHourRejectedUntil = parsed.fiveHourRejectedUntilEpoch;
    const fiveHourRejected = fiveHourStatus === 'rejected';
    const fiveHourRejectedUntilEpoch =
      typeof storedFiveHourRejectedUntil === 'number'
        ? storedFiveHourRejectedUntil
        : 0;
    const sevenDayRejected = sevenDayStatus === 'rejected';
    const storedTs = parsed.ts;
    const lastUpdatedEpoch = typeof storedTs === 'number' ? storedTs : 0;
    const storedBlockedUntil = parsed.blockedUntilEpoch;
    const storedAuthFailureBlockedUntil = parsed.authFailureBlockedUntilEpoch;
    const blockedUntilEpoch = Math.max(
      typeof storedBlockedUntil === 'number' ? storedBlockedUntil : 0,
      typeof storedAuthFailureBlockedUntil === 'number'
        ? storedAuthFailureBlockedUntil
        : 0,
    );
    const storedSubscriptionDisabledEpoch = parsed.subscriptionDisabledEpoch;
    const subscriptionDisabledEpoch =
      typeof storedSubscriptionDisabledEpoch === 'number'
        ? storedSubscriptionDisabledEpoch
        : 0;
    const nowEpochSeconds = Date.now() / 1000;
    const subscriptionDisabled =
      subscriptionDisabledEpoch > 0 &&
      nowEpochSeconds - subscriptionDisabledEpoch <
        PERMISSION_DISABLED_COOLDOWN_SECONDS;
    return {
      fiveHourUtilization: num('anthropic-ratelimit-unified-5h-utilization'),
      fiveHourReset: num('anthropic-ratelimit-unified-5h-reset'),
      sevenDayUtilization: num('anthropic-ratelimit-unified-7d-utilization'),
      sevenDayReset: num(SEVEN_DAY_RESET_HEADER),
      blocked:
        status === 'blocked' ||
        fiveHourStatus === 'blocked' ||
        sevenDayStatus === 'blocked',
      rejected: unifiedRejected || fiveHourRejected || sevenDayRejected,
      unifiedRejected,
      fiveHourRejected,
      fiveHourRejectedUntilEpoch,
      sevenDayRejected,
      unifiedStatus: status ?? null,
      overageDisabledReason: overageDisabledReason ?? null,
      modelWeeklyLimits: {
        ...readModelWeeklyLimits(parsed),
      },
      lastUpdatedEpoch,
      blockedUntilEpoch,
      rateLimitBlockedUntilEpoch:
        typeof storedBlockedUntil === 'number' ? storedBlockedUntil : 0,
      subscriptionDisabled,
    };
  } catch {
    return null;
  }
};

export const isFiveHourRejectionActive = (
  snapshot: {
    fiveHourRejected: boolean;
    fiveHourReset: number;
    fiveHourRejectedUntilEpoch?: number;
  },
  nowEpochSeconds: number,
): boolean =>
  Math.max(
    snapshot.fiveHourRejectedUntilEpoch ?? 0,
    snapshot.fiveHourRejected ? snapshot.fiveHourReset : 0,
  ) > nowEpochSeconds;

export const isSevenDayModelRejectionActive = (
  snapshot: { modelWeeklyLimits: Record<string, ModelWeeklyLimit | undefined> },
  nowEpochSeconds: number,
): boolean => {
  const sevenDay = snapshot.modelWeeklyLimits[SEVEN_DAY_LIMIT_TYPE];
  return (
    sevenDay !== undefined &&
    sevenDay.rejected === true &&
    nowEpochSeconds <= sevenDay.resetsAt
  );
};
