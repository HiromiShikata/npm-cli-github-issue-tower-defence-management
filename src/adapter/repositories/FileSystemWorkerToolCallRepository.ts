import { randomUUID } from 'crypto';
import {
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'fs/promises';
import { join } from 'path';

export const WORKER_TOOL_CALL_WINDOW_MS = 60 * 60 * 1000;
export const WORKER_LOG_MAX_LINE_BYTES = 4 * 1024 * 1024;

const LOCK_RETRY_MS = 50;
const LOCK_TIMEOUT_MS_DEFAULT = 10 * 1000;
const STALE_LOCK_MS = 60 * 1000;
const READ_CHUNK_BYTES = 64 * 1024;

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

const sleep = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const errorCode = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : undefined;

const acquireLock = async (
  lockPath: string,
  timeoutMs: number,
): Promise<void> => {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.close();
      return;
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') {
        throw error;
      }
      try {
        const lockStat = await stat(lockPath);
        if (Date.now() - lockStat.mtimeMs > STALE_LOCK_MS) {
          await unlink(lockPath);
          continue;
        }
      } catch (statError) {
        if (errorCode(statError) !== 'ENOENT') {
          throw statError;
        }
      }
      await sleep(LOCK_RETRY_MS);
    }
  }
  throw new Error(
    `Could not acquire worker tool call lock ${lockPath} after ${timeoutMs} milliseconds`,
  );
};

const releaseLock = async (lockPath: string): Promise<void> => {
  await unlink(lockPath).catch((error: unknown) => {
    if (errorCode(error) !== 'ENOENT') {
      throw error;
    }
  });
};

const parseToolResultTime = (line: string): number | null => {
  if (!line.includes('"tool_result"')) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(value)) {
    return null;
  }
  const rawTime =
    typeof value.written_at === 'string'
      ? value.written_at
      : typeof value.timestamp === 'string'
        ? value.timestamp
        : null;
  if (rawTime === null) {
    return null;
  }
  const time = Date.parse(rawTime);
  return Number.isNaN(time) ? null : time;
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
      await acquireLock(
        lockPath,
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
    try {
      const state = await this.readState();
      const cutoff = nowMs - WORKER_TOOL_CALL_WINDOW_MS;
      const names = (await readdir(this.params.logDirectory)).filter((name) =>
        name.endsWith('.log'),
      );
      const nextState: StoredState = {};
      const seenIdentities = new Set<string>();
      const lineBuffer = Buffer.allocUnsafe(WORKER_LOG_MAX_LINE_BYTES);

      for (const name of names) {
        const filePath = join(this.params.logDirectory, name);
        let fileStat;
        try {
          fileStat = await stat(filePath);
        } catch (error) {
          if (errorCode(error) === 'ENOENT') continue;
          throw error;
        }
        const identity = `${fileStat.dev}:${fileStat.ino}:${name}`;
        if (fileStat.mtimeMs <= cutoff || seenIdentities.has(identity)) {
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
    } finally {
      await releaseLock(lockPath);
    }
  };

  private readState = async (): Promise<StoredState> => {
    try {
      const parsed = parseState(
        JSON.parse(await readFile(this.params.stateFilePath, 'utf8')),
      );
      if (parsed !== null) {
        return parsed;
      }
    } catch {
      try {
        await stat(this.params.stateFilePath);
      } catch (error) {
        if (errorCode(error) === 'ENOENT') {
          return {};
        }
        throw error;
      }
      this.params.reportError?.(
        `Could not parse worker tool call state ${this.params.stateFilePath}`,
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
      return parsed ?? {};
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return null;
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
      await unlink(temporaryPath).catch(() => undefined);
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
        for (let index = 0; index < result.bytesRead; index++) {
          const byte = buffer[index];
          position++;
          if (byte === 10) {
            if (oversize) {
              this.params.reportError?.(
                `Worker log line in ${fileName} is ${lineLength} bytes, exceeding ${WORKER_LOG_MAX_LINE_BYTES}`,
              );
            } else {
              const line = lineBuffer
                .subarray(0, lineLength)
                .toString('utf8')
                .replace(/\r$/, '');
              const machineMatch = /^aw phase log-opened \S+ (\S+)$/.exec(line);
              if (machineMatch !== null) {
                state.machine = machineMatch[1];
              }
              const time = parseToolResultTime(line);
              if (time !== null && time > nowMs) {
                state.offset = lineStart;
                return;
              }
              if (time !== null) {
                state.times.push(time);
              }
            }
            consumedOffset = position;
            lineStart = position;
            lineLength = 0;
            oversize = false;
          } else {
            lineLength++;
            if (lineLength > WORKER_LOG_MAX_LINE_BYTES) {
              oversize = true;
            } else if (!oversize) {
              lineBuffer[lineLength - 1] = byte;
            }
          }
        }
      }
      state.offset = consumedOffset;
    } finally {
      await handle.close();
    }
  };
}
