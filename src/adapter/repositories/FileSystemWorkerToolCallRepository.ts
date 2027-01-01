import { randomUUID } from 'crypto';
import { type Stats, statSync } from 'fs';
import {
  open,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'fs/promises';
import { join } from 'path';
import { withExclusiveFileLock } from './fileLock';

export const WORKER_TOOL_CALL_WINDOW_MS = 60 * 60 * 1000;
export const WORKER_LOG_MAX_LINE_BYTES = 4 * 1024 * 1024;

const LOCK_TIMEOUT_MS_DEFAULT = 10 * 1000;
const READ_CHUNK_BYTES = 1024 * 1024;
const LOG_OPENED_PREFIX = Buffer.from('aw phase log-opened ');
const TOOL_RESULT_MARKER = Buffer.from('"tool_result"');

type StoredLogState = {
  offset: number;
  name?: string;
  machine: string | null;
  times: number[];
};

type StoredState = Record<string, StoredLogState>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseState = (value: unknown): StoredState | null => {
  if (!isRecord(value)) {
    return null;
  }
  const state: StoredState = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      !isRecord(entry) ||
      typeof entry.offset !== 'number' ||
      !Number.isInteger(entry.offset) ||
      entry.offset < 0 ||
      (entry.machine !== null && typeof entry.machine !== 'string') ||
      !Array.isArray(entry.times) ||
      !entry.times.every(
        (time): time is number =>
          typeof time === 'number' && Number.isFinite(time),
      )
    ) {
      return null;
    }
    state[key] = {
      offset: entry.offset,
      machine: entry.machine,
      times: entry.times,
    };
  }
  return state;
};

const errorCode = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : undefined;

type ToolResultParseResult = {
  time: number | null;
  malformed: boolean;
};

const parseToolResultTime = (line: string): ToolResultParseResult => {
  if (!line.includes('"tool_result"')) {
    return { time: null, malformed: false };
  }
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { time: null, malformed: true };
  }
  if (!isRecord(value)) {
    return { time: null, malformed: false };
  }
  const rawTime =
    typeof value.written_at === 'string'
      ? value.written_at
      : typeof value.timestamp === 'string'
        ? value.timestamp
        : null;
  if (rawTime === null) {
    return { time: null, malformed: false };
  }
  const time = Date.parse(rawTime);
  return { time: Number.isNaN(time) ? null : time, malformed: false };
};

const LAUNCH_TIME_IN_LOG_NAME =
  /_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.log$/;
// A worker log is written only while its worker runs. The longest launch-to-last-
// write gap measured on a real log directory is 6.07 hours, so a log whose name
// time is more than 24 hours before the window start cannot be in the window.
// The margin also covers a name time read as UTC when it was local time.
const LOG_WRITE_AFTER_LAUNCH_MARGIN_MS = 24 * 60 * 60 * 1000;

const launchTimeFromLogName = (name: string): number | null => {
  const match = LAUNCH_TIME_IN_LOG_NAME.exec(name);
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match
    .slice(1)
    .map((part) => Number(part));
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return null;
  return Date.UTC(year, month - 1, day, hour, minute, second);
};

// A name without a launch time is always checked with stat. A name with one is
// checked only when its worker could still have written within the window.
const mayBeWrittenInWindow = (name: string, cutoff: number): boolean => {
  const launchedAt = launchTimeFromLogName(name);
  return (
    launchedAt === null ||
    launchedAt + LOG_WRITE_AFTER_LAUNCH_MARGIN_MS > cutoff
  );
};

const statRecentLogFilesSync = (
  logDirectory: string,
  names: readonly string[],
  cutoff: number,
): { name: string; filePath: string; fileStat: Stats }[] => {
  const recent: { name: string; filePath: string; fileStat: Stats }[] = [];
  for (const name of names) {
    if (!mayBeWrittenInWindow(name, cutoff)) continue;
    const filePath = join(logDirectory, name);
    const fileStat = statSync(filePath, { throwIfNoEntry: false });
    if (fileStat === undefined) continue;
    if (fileStat.mtimeMs > cutoff) recent.push({ name, filePath, fileStat });
  }
  return recent;
};

export class FileSystemWorkerToolCallRepository {
  constructor(
    private readonly params: {
      logDirectory: string;
      stateFilePath: string;
      reportError?: (message: string) => void;
      lockTimeoutMs?: number;
    },
  ) {}

  countByHostname = async (
    nowMs: number,
  ): Promise<ReadonlyMap<string, number>> => {
    const lockPath = `${this.params.stateFilePath}.lock`;
    try {
      return await withExclusiveFileLock(
        lockPath,
        async () => this.readAndCountLogs(nowMs),
        this.params.lockTimeoutMs ?? LOCK_TIMEOUT_MS_DEFAULT,
      );
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !error.message.startsWith('Could not acquire')
      )
        throw error;
      const state = await this.readStateOrNull();
      if (state === null) throw error;
      return this.countState(state, nowMs);
    }
  };

  private readAndCountLogs = async (
    nowMs: number,
  ): Promise<ReadonlyMap<string, number>> => {
    const state = await this.readState();
    const cutoff = nowMs - WORKER_TOOL_CALL_WINDOW_MS;
    const names = (await readdir(this.params.logDirectory)).filter((name) =>
      name.endsWith('.log'),
    );
    const nextState: StoredState = {};
    const seenIdentities = new Set<string>();
    const lineBuffer = Buffer.allocUnsafe(WORKER_LOG_MAX_LINE_BYTES);

    for (const { name, filePath, fileStat } of statRecentLogFilesSync(
      this.params.logDirectory,
      names,
      cutoff,
    )) {
      const identity = `${fileStat.dev}:${fileStat.ino}:${name}`;
      if (seenIdentities.has(identity)) {
        continue;
      }
      seenIdentities.add(identity);
      const previous = state[identity];
      const initial =
        previous !== undefined && fileStat.size >= previous.offset
          ? previous
          : { offset: 0, name, machine: null, times: [] };
      const current: StoredLogState = {
        offset: initial.offset,
        name,
        machine: initial.machine,
        times: initial.times.filter((time) => time > cutoff && time <= nowMs),
      };
      if (fileStat.size > current.offset) {
        try {
          await this.readLog(
            filePath,
            name,
            fileStat.size,
            current,
            lineBuffer,
            nowMs,
          );
        } catch (error) {
          if (errorCode(error) !== 'ENOENT') throw error;
          continue;
        }
      }
      current.times = current.times.filter(
        (time) => time > cutoff && time <= nowMs,
      );
      nextState[identity] = current;
    }

    await this.writeState(nextState);
    return this.countState(nextState, nowMs);
  };

  private readState = async (): Promise<StoredState> => {
    try {
      const parsed = parseState(
        JSON.parse(await readFile(this.params.stateFilePath, 'utf8')),
      );
      if (parsed !== null) {
        return parsed;
      }
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return {};
      this.params.reportError?.(
        `Could not read or parse worker tool call state ${this.params.stateFilePath}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return {};
    }
    this.params.reportError?.(
      `Could not parse worker tool call state ${this.params.stateFilePath}`,
    );
    return {};
  };

  private readStateOrNull = async (): Promise<StoredState | null> => {
    try {
      const parsed = parseState(
        JSON.parse(await readFile(this.params.stateFilePath, 'utf8')),
      );
      if (parsed !== null) return parsed;
      this.params.reportError?.(
        `Could not parse worker tool call state ${this.params.stateFilePath}`,
      );
      return {};
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return null;
      this.params.reportError?.(
        `Could not read or parse worker tool call state ${this.params.stateFilePath}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return {};
    }
  };

  private countState = (
    state: StoredState,
    nowMs: number,
  ): ReadonlyMap<string, number> => {
    const cutoff = nowMs - WORKER_TOOL_CALL_WINDOW_MS;
    const counts = new Map<string, number>();
    for (const entry of Object.values(state)) {
      const count = entry.times.filter(
        (time) => time > cutoff && time <= nowMs,
      ).length;
      if (entry.machine !== null && count > 0)
        counts.set(entry.machine, (counts.get(entry.machine) ?? 0) + count);
    }
    return counts;
  };

  private writeState = async (state: StoredState): Promise<void> => {
    const temporaryPath = `${this.params.stateFilePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, JSON.stringify(state));
      await rename(temporaryPath, this.params.stateFilePath);
    } finally {
      await unlink(temporaryPath).catch((error: unknown) => {
        if (errorCode(error) !== 'ENOENT') {
          this.params.reportError?.(
            `Could not remove temporary worker tool call state file ${temporaryPath}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      });
    }
  };

  private readLog = async (
    filePath: string,
    fileName: string,
    fileSize: number,
    state: StoredLogState,
    lineBuffer: Buffer,
    nowMs: number,
  ): Promise<void> => {
    const handle = await open(filePath, 'r');
    let lineLength = 0;
    let oversize = false;
    let malformedToolResultReported = false;
    let consumedOffset = state.offset;
    let position = state.offset;
    let lineStart = state.offset;
    try {
      while (position < fileSize) {
        const size = Math.min(READ_CHUNK_BYTES, fileSize - position);
        const buffer = Buffer.allocUnsafe(size);
        const result = await handle.read(buffer, 0, size, position);
        if (result.bytesRead === 0) {
          break;
        }
        let chunkOffset = 0;
        while (chunkOffset < result.bytesRead) {
          const newlineOffset = buffer.indexOf(10, chunkOffset);
          const segmentEnd =
            newlineOffset === -1 ? result.bytesRead : newlineOffset;
          const segmentLength = segmentEnd - chunkOffset;
          position += segmentLength;
          const lineSegmentStart = lineLength;
          lineLength += segmentLength;
          if (!oversize) {
            if (lineLength > WORKER_LOG_MAX_LINE_BYTES) {
              oversize = true;
            } else {
              buffer.copy(
                lineBuffer,
                lineSegmentStart,
                chunkOffset,
                segmentEnd,
              );
            }
          }
          if (newlineOffset === -1) break;
          position++;
          if (oversize) {
            this.params.reportError?.(
              `Worker log line in ${fileName} is ${lineLength} bytes, exceeding ${WORKER_LOG_MAX_LINE_BYTES}`,
            );
          } else if (
            lineBuffer.subarray(0, lineLength).indexOf(LOG_OPENED_PREFIX) ===
              0 ||
            lineBuffer.subarray(0, lineLength).indexOf(TOOL_RESULT_MARKER) !==
              -1
          ) {
            const line = lineBuffer
              .subarray(0, lineLength)
              .toString('utf8')
              .replace(/\r$/, '');
            const machineMatch = /^aw phase log-opened \S+ (\S+)$/.exec(line);
            if (machineMatch !== null) state.machine = machineMatch[1];
            const parsedToolResult = parseToolResultTime(line);
            if (parsedToolResult.malformed && !malformedToolResultReported) {
              this.params.reportError?.(
                `Could not parse tool result line in worker log ${fileName}`,
              );
              malformedToolResultReported = true;
            }
            const time = parsedToolResult.time;
            if (time !== null && time > nowMs) {
              state.offset = lineStart;
              return;
            }
            if (time !== null) state.times.push(time);
          }
          consumedOffset = position;
          lineStart = position;
          lineLength = 0;
          oversize = false;
          chunkOffset = newlineOffset + 1;
        }
      }
      state.offset = consumedOffset;
    } finally {
      await handle.close();
    }
  };
}

export const readWorkerToolCallCounts = async (params: {
  logDirectory: string;
  stateFilePath: string;
  nowMs: number;
  reportError?: (message: string) => void;
}): Promise<ReadonlyMap<string, number> | null> => {
  try {
    return await new FileSystemWorkerToolCallRepository({
      logDirectory: params.logDirectory,
      stateFilePath: params.stateFilePath,
      reportError: params.reportError,
    }).countByHostname(params.nowMs);
  } catch (error) {
    params.reportError?.(
      `Could not count worker tool calls: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
};

export const workerToolCallCountForHostname = (
  counts: ReadonlyMap<string, number> | null,
  hostname: string | null,
): number | null =>
  hostname === null || counts === null ? null : (counts.get(hostname) ?? 0);
