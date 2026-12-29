import * as fs from 'fs';
import { createHash } from 'crypto';
import * as path from 'path';
import {
  cacheDir,
  hashToken,
  writeFiveHourRejection,
  writeSevenDayRejection,
} from './RateLimitCache';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

type WorkerLogScanIndexEntry = {
  inode: number;
  size: number;
  offset: number;
  headHash: string;
  anchorHash: string;
  fingerprintPrefix: string | null;
  resetsAt: number;
  sevenDayResetsAt?: number;
};

const workerLogPattern = /^.+_\d+_\d{8}_\d{6}\.log$/;
const workerLogScanChunkSize = 1024 * 1024;
const readSync = fs.readSync;

const parseRateLimitEventLine = (
  line: string,
): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) ? parsed : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
};

const isWorkerLogScanIndexEntry = (
  value: unknown,
): value is WorkerLogScanIndexEntry => {
  if (!isRecord(value)) return false;
  return (
    typeof value.inode === 'number' &&
    typeof value.size === 'number' &&
    typeof value.offset === 'number' &&
    typeof value.headHash === 'string' &&
    typeof value.anchorHash === 'string' &&
    (typeof value.fingerprintPrefix === 'string' ||
      value.fingerprintPrefix === null) &&
    typeof value.resetsAt === 'number' &&
    typeof value.sevenDayResetsAt === 'number'
  );
};

const applyRateLimitEvent = (
  entry: WorkerLogScanIndexEntry,
  parsed: Record<string, unknown>,
): void => {
  if (parsed.type !== 'rate_limit_event') return;
  const info = parsed.rate_limit_info;
  if (!isRecord(info) || info.status !== 'rejected') return;
  if (typeof info.resetsAt !== 'number') return;
  if (info.rateLimitType === 'five_hour') {
    entry.resetsAt = Math.max(entry.resetsAt, info.resetsAt);
  }
  if (info.rateLimitType === 'seven_day') {
    entry.sevenDayResetsAt = Math.max(
      entry.sevenDayResetsAt ?? 0,
      info.resetsAt,
    );
  }
};

const hashFileRange = (
  fileDescriptor: number,
  start: number,
  length: number,
): string => {
  const buffer = Buffer.alloc(length);
  let bytesRead = 0;
  while (bytesRead < length) {
    const read = readSync(
      fileDescriptor,
      buffer,
      bytesRead,
      length - bytesRead,
      start + bytesRead,
    );
    if (read === 0) break;
    bytesRead += read;
  }
  return createHash('sha256')
    .update(buffer.subarray(0, bytesRead))
    .digest('hex');
};

const resetWorkerLogScanEntry = (inode: number): WorkerLogScanIndexEntry => ({
  inode,
  size: 0,
  offset: 0,
  headHash: createHash('sha256').update(Buffer.alloc(0)).digest('hex'),
  anchorHash: createHash('sha256').update(Buffer.alloc(0)).digest('hex'),
  fingerprintPrefix: null,
  resetsAt: 0,
  sevenDayResetsAt: 0,
});

const loadWorkerLogScanIndex = (
  indexPath: string,
): Record<string, WorkerLogScanIndexEntry> => {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (!isRecord(parsed)) return {};
    const index: Record<string, WorkerLogScanIndexEntry> = {};
    for (const [filePath, value] of Object.entries(parsed)) {
      if (isWorkerLogScanIndexEntry(value)) {
        index[filePath] = value;
      }
    }
    return index;
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return {};
    console.error(`Unable to parse worker log scan index ${indexPath}.`, error);
    return {};
  }
};

const saveWorkerLogScanIndex = (
  indexPath: string,
  index: Record<string, WorkerLogScanIndexEntry>,
): void => {
  const temporaryPath = `${indexPath}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(temporaryPath, JSON.stringify(index));
    fs.renameSync(temporaryPath, indexPath);
  } catch (error) {
    console.error(`Unable to write worker log scan index ${indexPath}.`, error);
  }
};

const scanWorkerLog = (
  filePath: string,
  entry: WorkerLogScanIndexEntry,
  fileSize: number,
): void => {
  let fileDescriptor: number | null = null;
  let pending = Buffer.alloc(0);
  const readBuffer = Buffer.alloc(workerLogScanChunkSize);
  let committedOffset = entry.offset;
  try {
    fileDescriptor = fs.openSync(filePath, 'r');
    while (committedOffset + pending.length < fileSize) {
      const readOffset = committedOffset + pending.length;
      const bytesToRead = Math.min(
        workerLogScanChunkSize,
        fileSize - readOffset,
      );
      const bytesRead = fs.readSync(
        fileDescriptor,
        readBuffer,
        0,
        bytesToRead,
        readOffset,
      );
      if (bytesRead === 0) break;
      pending = Buffer.concat([pending, readBuffer.subarray(0, bytesRead)]);
      let newlineIndex = pending.indexOf(0x0a);
      while (newlineIndex !== -1) {
        const line = pending.subarray(0, newlineIndex).toString('utf8');
        if (entry.fingerprintPrefix === null) {
          const fingerprintMatch = line.match(/sha256_prefix=([0-9a-f]{8})/);
          if (fingerprintMatch !== null) {
            entry.fingerprintPrefix = fingerprintMatch[1];
          }
        }
        if (line.includes('rate_limit_event')) {
          const parsed = parseRateLimitEventLine(line);
          if (parsed !== null) applyRateLimitEvent(entry, parsed);
        }
        const lineLength = newlineIndex + 1;
        committedOffset += lineLength;
        pending = pending.subarray(lineLength);
        newlineIndex = pending.indexOf(0x0a);
      }
    }
    entry.offset = committedOffset;
    entry.size = fileSize;
    entry.headHash = hashFileRange(
      fileDescriptor,
      0,
      Math.min(4096, committedOffset),
    );
    entry.anchorHash = hashFileRange(
      fileDescriptor,
      Math.max(0, committedOffset - 4096),
      Math.min(4096, committedOffset),
    );
    if (pending.length > 0 && pending.includes('rate_limit_event')) {
      const line = pending.toString('utf8');
      const parsed = parseRateLimitEventLine(line);
      if (parsed !== null) applyRateLimitEvent(entry, parsed);
    }
  } finally {
    if (fileDescriptor !== null) fs.closeSync(fileDescriptor);
  }
};

export const parseFiveHourRejectionFromWorkerLog = (
  logText: string,
): { fingerprintPrefix: string; resetsAt: number } | null => {
  const fingerprintMatch = logText.match(/sha256_prefix=([0-9a-f]{8})/);
  if (fingerprintMatch === null) return null;
  let resetsAt = 0;
  for (const line of logText.split('\n')) {
    const parsed = parseRateLimitEventLine(line);
    if (parsed === null) continue;
    const info = parsed.rate_limit_info;
    if (parsed.type !== 'rate_limit_event' || !isRecord(info)) continue;
    if (
      info.rateLimitType === 'five_hour' &&
      info.status === 'rejected' &&
      typeof info.resetsAt === 'number'
    ) {
      resetsAt = Math.max(resetsAt, info.resetsAt);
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
      .filter((fileName) => workerLogPattern.test(fileName))
      .map((fileName) => path.resolve(input.logsDirectory, fileName));
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return;
    console.error(
      `Unable to read worker log directory ${input.logsDirectory}.`,
      error,
    );
    return;
  }
  const baseDir = input.cacheBaseDirectory ?? cacheDir();
  const indexPath = path.join(baseDir, 'worker-log-scan-index.json');
  const indexExists = fs.existsSync(indexPath);
  const index = loadWorkerLogScanIndex(indexPath);
  const nextIndex: Record<string, WorkerLogScanIndexEntry> = {};
  for (const filePath of files) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') continue;
      console.error(`Unable to read worker log file ${filePath}.`, error);
      continue;
    }
    if (stat.mtimeMs / 1000 < input.nowEpochSeconds - 7 * 24 * 3600) continue;
    const isWithinFiveHours =
      stat.mtimeMs / 1000 >= input.nowEpochSeconds - 5 * 3600;
    const existingEntry = index[filePath];
    let entry =
      existingEntry !== undefined &&
      existingEntry.inode === stat.ino &&
      stat.size >= existingEntry.offset &&
      stat.size >= existingEntry.size
        ? { ...existingEntry }
        : resetWorkerLogScanEntry(stat.ino);
    if (entry.offset > 0 && existingEntry !== undefined) {
      let contentMatches = false;
      let verificationFileDescriptor: number | null = null;
      try {
        if (stat.size >= entry.offset) {
          verificationFileDescriptor = fs.openSync(filePath, 'r');
          const headHash = hashFileRange(
            verificationFileDescriptor,
            0,
            Math.min(4096, entry.offset),
          );
          const anchorHash = hashFileRange(
            verificationFileDescriptor,
            Math.max(0, entry.offset - 4096),
            Math.min(4096, entry.offset),
          );
          contentMatches =
            headHash === entry.headHash && anchorHash === entry.anchorHash;
        }
      } catch (error) {
        if (isRecord(error) && error.code === 'ENOENT') continue;
        console.error(`Unable to read worker log file ${filePath}.`, error);
        if (isWithinFiveHours) nextIndex[filePath] = entry;
        continue;
      } finally {
        if (verificationFileDescriptor !== null)
          fs.closeSync(verificationFileDescriptor);
      }
      if (!contentMatches) entry = resetWorkerLogScanEntry(stat.ino);
    }
    try {
      scanWorkerLog(filePath, entry, stat.size);
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') continue;
      if (isWithinFiveHours) nextIndex[filePath] = entry;
      console.error(`Unable to read worker log file ${filePath}.`, error);
      continue;
    }
    if (isWithinFiveHours) nextIndex[filePath] = entry;
    if (
      isWithinFiveHours &&
      entry.fingerprintPrefix !== null &&
      entry.resetsAt > input.nowEpochSeconds
    ) {
      const token = input.tokens.find(
        (candidate) =>
          hashToken(candidate).slice(0, 8) === entry.fingerprintPrefix,
      );
      if (token !== undefined) {
        try {
          writeFiveHourRejection(token, entry.resetsAt, baseDir);
        } catch (error) {
          console.error(
            `Unable to record worker log rejection for ${filePath}.`,
            error,
          );
        }
      }
    }
    if (
      entry.fingerprintPrefix !== null &&
      (entry.sevenDayResetsAt ?? 0) > input.nowEpochSeconds
    ) {
      const token = input.tokens.find(
        (candidate) =>
          hashToken(candidate).slice(0, 8) === entry.fingerprintPrefix,
      );
      if (token !== undefined) {
        try {
          writeSevenDayRejection(token, entry.sevenDayResetsAt ?? 0, baseDir);
        } catch (error) {
          console.error(
            `Unable to record worker log seven-day rejection for ${filePath}.`,
            error,
          );
        }
      }
    }
  }
  if (indexExists || Object.keys(nextIndex).length > 0) {
    saveWorkerLogScanIndex(indexPath, nextIndex);
  }
};
