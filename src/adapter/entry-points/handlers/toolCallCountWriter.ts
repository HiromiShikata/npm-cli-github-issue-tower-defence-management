import fs from 'fs';
import path from 'path';
import {
  TOOL_CALL_WINDOW_MS,
  pruneToolCallTimes,
} from '../../../domain/usecases/dashboard/CountToolCallsUseCase';

export { TOOL_CALL_WINDOW_MS } from '../../../domain/usecases/dashboard/CountToolCallsUseCase';

export const TOOL_CALL_STATE_FILE_NAME = 'tool-call-state.json';
export type ToolCallLogState = { offset: number; hostname: string | null };
export type ToolCallState = {
  capturedAt: string;
  logs: Record<string, ToolCallLogState>;
  toolCallTimesMsByHostname: Record<string, number[]>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isToolCallLogState = (value: unknown): value is ToolCallLogState =>
  isRecord(value) &&
  typeof value.offset === 'number' &&
  (typeof value.hostname === 'string' || value.hostname === null);

const isNumberArray = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((time) => typeof time === 'number');

export const parseToolCallLogHostname = (text: string): string | null => {
  const matches = [...text.matchAll(/^aw phase log-opened \S+ (\S+)\s*$/gm)];
  return matches.length === 0 ? null : matches[matches.length - 1][1];
};

export const parseToolCallTimeMs = (line: string): number | null => {
  const match = line.match(/"timestamp"\s*:\s*"([^"]+)"/);
  if (!match) return null;
  const time = Date.parse(match[1]);
  return Number.isFinite(time) ? time : null;
};

export const readToolCallState = (
  dashboardDataDir: string,
): ToolCallState | null => {
  try {
    const value: unknown = JSON.parse(
      fs.readFileSync(
        path.join(dashboardDataDir, TOOL_CALL_STATE_FILE_NAME),
        'utf8',
      ),
    );
    if (typeof value !== 'object' || value === null) return null;
    if (!isRecord(value)) return null;
    const data = value;
    if (
      typeof data.capturedAt !== 'string' ||
      typeof data.logs !== 'object' ||
      typeof data.toolCallTimesMsByHostname !== 'object'
    )
      return null;
    if (!isRecord(data.logs) || !isRecord(data.toolCallTimesMsByHostname))
      return null;
    const logs: Record<string, ToolCallLogState> = {};
    for (const [name, entry] of Object.entries(data.logs)) {
      if (!isToolCallLogState(entry)) return null;
      logs[name] = {
        offset: entry.offset,
        hostname: entry.hostname,
      };
    }
    const toolCallTimesMsByHostname: Record<string, number[]> = {};
    for (const [hostname, times] of Object.entries(
      data.toolCallTimesMsByHostname,
    )) {
      if (!isNumberArray(times)) return null;
      toolCallTimesMsByHostname[hostname] = [...times];
    }
    return { capturedAt: data.capturedAt, logs, toolCallTimesMsByHostname };
  } catch {
    return null;
  }
};

export const writeToolCallCounts = async (params: {
  dashboardDataDir: string | null | undefined;
  logDirectory: string;
  now?: Date;
  reportError?: (message: string) => void;
}): Promise<void> => {
  if (!params.dashboardDataDir) return;
  const now = params.now ?? new Date();
  const lock = path.join(params.dashboardDataDir, 'tool-call-state.lock');
  fs.mkdirSync(params.dashboardDataDir, { recursive: true });
  try {
    fs.writeFileSync(lock, '', { flag: 'wx' });
  } catch {
    try {
      if (now.getTime() - fs.statSync(lock).mtimeMs > 120000) {
        fs.unlinkSync(lock);
        fs.writeFileSync(lock, '', { flag: 'wx' });
      } else return;
    } catch {
      return;
    }
  }
  try {
    const old = readToolCallState(params.dashboardDataDir);
    const state: ToolCallState = old ?? {
      capturedAt: now.toISOString(),
      logs: {},
      toolCallTimesMsByHostname: {},
    };
    const start = now.getTime() - TOOL_CALL_WINDOW_MS;
    let names: string[] = [];
    try {
      names = fs
        .readdirSync(params.logDirectory)
        .filter((name) => name.endsWith('.log'));
    } catch {
      names = [];
    }
    const logs: Record<string, ToolCallLogState> = {};
    for (const name of names) {
      const file = path.join(params.logDirectory, name);
      try {
        const stat = fs.statSync(file);
        if (stat.mtimeMs < start) continue;
        const prior = state.logs[name] ?? { offset: 0, hostname: null };
        let descriptor: number | null = null;
        try {
          descriptor = fs.openSync(file, 'r');
          let hostname = prior.hostname;
          if (hostname === null) {
            const probe = Buffer.alloc(65536);
            const bytesRead = fs.readSync(
              descriptor,
              probe,
              0,
              probe.length,
              0,
            );
            hostname = parseToolCallLogHostname(
              probe.subarray(0, bytesRead).toString('utf8'),
            );
          }
          if (hostname === null) {
            logs[name] = prior;
            continue;
          }
          const offset = stat.size < prior.offset ? 0 : prior.offset;
          let readOffset = offset;
          let pending = Buffer.alloc(0);
          let consumedBytes = 0;
          while (readOffset < stat.size) {
            const chunkSize = Math.min(1024 * 1024, stat.size - readOffset);
            const chunk = Buffer.alloc(chunkSize);
            const bytesRead = fs.readSync(
              descriptor,
              chunk,
              0,
              chunkSize,
              readOffset,
            );
            if (bytesRead === 0) break;
            const buffer = Buffer.concat([
              pending,
              chunk.subarray(0, bytesRead),
            ]);
            const lastNewline = buffer.lastIndexOf(0x0a);
            if (lastNewline >= 0) {
              for (const line of buffer
                .subarray(0, lastNewline)
                .toString('utf8')
                .split('\n')) {
                if (!line.includes('tool_result')) continue;
                const time = parseToolCallTimeMs(line);
                if (time !== null && time >= start)
                  (state.toolCallTimesMsByHostname[hostname] ??= []).push(time);
              }
              const consumed = lastNewline + 1;
              consumedBytes += consumed;
              readOffset = offset + consumedBytes;
              pending = buffer.subarray(consumed);
            } else {
              pending = buffer;
              readOffset = stat.size;
            }
          }
          logs[name] = { offset: offset + consumedBytes, hostname };
        } finally {
          if (descriptor !== null) fs.closeSync(descriptor);
        }
      } catch {
        params.reportError?.('could not read a tool call log');
        logs[name] = state.logs[name] ?? { offset: 0, hostname: null };
      }
    }
    state.logs = logs;
    for (const hostname of Object.keys(state.toolCallTimesMsByHostname))
      state.toolCallTimesMsByHostname[hostname] = pruneToolCallTimes(
        state.toolCallTimesMsByHostname[hostname],
        now.getTime(),
      );
    state.capturedAt = now.toISOString();
    const temp = `${path.join(params.dashboardDataDir, TOOL_CALL_STATE_FILE_NAME)}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state));
    fs.renameSync(
      temp,
      path.join(params.dashboardDataDir, TOOL_CALL_STATE_FILE_NAME),
    );
  } finally {
    try {
      fs.unlinkSync(lock);
    } catch {}
  }
};
