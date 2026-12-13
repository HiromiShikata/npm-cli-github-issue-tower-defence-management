import * as fs from 'fs';
import * as path from 'path';
import { hashToken, writeFiveHourRejection } from './RateLimitCache';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const parseFiveHourRejectionFromWorkerLog = (
  logText: string,
): { fingerprintPrefix: string; resetsAt: number } | null => {
  const fingerprintMatch = logText.match(/sha256_prefix=([0-9a-f]{8})/);
  if (fingerprintMatch === null) return null;
  let resetsAt = 0;
  for (const line of logText.split('\n')) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed)) continue;
      const event = parsed;
      const info = event.rate_limit_info;
      if (event.type !== 'rate_limit_event' || !isRecord(info)) continue;
      const rateLimitInfo = info;
      if (
        rateLimitInfo.rateLimitType === 'five_hour' &&
        rateLimitInfo.status === 'rejected' &&
        typeof rateLimitInfo.resetsAt === 'number'
      ) {
        resetsAt = Math.max(resetsAt, rateLimitInfo.resetsAt);
      }
    } catch {
      continue;
    }
  }
  return resetsAt > 0
    ? { fingerprintPrefix: fingerprintMatch[1], resetsAt }
    : null;
};

export const ingestFiveHourRejectionsFromWorkerLogs = (input: {
  tokens: string[];
  logsDirectory: string;
  nowEpochSeconds: number;
  cacheBaseDirectory?: string;
}): void => {
  let files: string[];
  try {
    files = fs
      .readdirSync(input.logsDirectory)
      .filter((fileName) => fileName.endsWith('.log'))
      .map((fileName) => path.join(input.logsDirectory, fileName));
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return;
    console.error(
      `Unable to read worker log directory ${input.logsDirectory}.`,
      error,
    );
    return;
  }
  for (const filePath of files) {
    let logText: string;
    try {
      const stat = fs.statSync(filePath);
      if (stat.mtimeMs / 1000 < input.nowEpochSeconds - 5 * 3600) continue;
      logText = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') continue;
      console.error(`Unable to read worker log file ${filePath}.`, error);
      continue;
    }
    const parsed = parseFiveHourRejectionFromWorkerLog(logText);
    if (parsed === null || parsed.resetsAt <= input.nowEpochSeconds) continue;
    const token = input.tokens.find(
      (candidate) =>
        hashToken(candidate).slice(0, 8) === parsed.fingerprintPrefix,
    );
    if (token !== undefined) {
      try {
        writeFiveHourRejection(
          token,
          parsed.resetsAt,
          input.cacheBaseDirectory,
        );
      } catch (error) {
        console.error(
          `Unable to record worker log rejection for ${filePath}.`,
          error,
        );
      }
    }
  }
};
