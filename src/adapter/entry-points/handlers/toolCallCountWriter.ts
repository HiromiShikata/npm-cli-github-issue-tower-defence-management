import fs from 'fs';
import path from 'path';
import { TOOL_CALL_WINDOW_MS, pruneToolCallTimes } from '../../../domain/usecases/dashboard/CountToolCallsUseCase';

export const TOOL_CALL_STATE_FILE_NAME = 'tool-call-state.json';
export type ToolCallLogState = { offset: number; hostname: string | null };
export type ToolCallState = { capturedAt: string; logs: Record<string, ToolCallLogState>; toolCallTimesMsByHostname: Record<string, number[]> };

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

export const readToolCallState = (dashboardDataDir: string): ToolCallState | null => {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(path.join(dashboardDataDir, TOOL_CALL_STATE_FILE_NAME), 'utf8'));
    if (typeof value !== 'object' || value === null) return null;
    const data = value as Record<string, unknown>;
    if (typeof data.capturedAt !== 'string' || typeof data.logs !== 'object' || typeof data.toolCallTimesMsByHostname !== 'object') return null;
    return data as ToolCallState;
  } catch { return null; }
};

export const writeToolCallCounts = async (params: { dashboardDataDir: string | null | undefined; logDirectory: string; now?: Date; reportError?: (message: string) => void }): Promise<void> => {
  if (!params.dashboardDataDir) return;
  const now = params.now ?? new Date();
  const lock = path.join(params.dashboardDataDir, 'tool-call-state.lock');
  fs.mkdirSync(params.dashboardDataDir, { recursive: true });
  try { fs.writeFileSync(lock, '', { flag: 'wx' }); } catch {
    try { if (now.getTime() - fs.statSync(lock).mtimeMs > 120000) { fs.unlinkSync(lock); fs.writeFileSync(lock, '', { flag: 'wx' }); } else return; } catch { return; }
  }
  try {
    const old = readToolCallState(params.dashboardDataDir);
    const state: ToolCallState = old ?? { capturedAt: now.toISOString(), logs: {}, toolCallTimesMsByHostname: {} };
    const start = now.getTime() - TOOL_CALL_WINDOW_MS;
    let names: string[] = [];
    try { names = fs.readdirSync(params.logDirectory).filter((name) => name.endsWith('.log')); } catch { names = []; }
    const logs: Record<string, ToolCallLogState> = {};
    for (const name of names) {
      const file = path.join(params.logDirectory, name);
      let stat: fs.Stats;
      try { stat = fs.statSync(file); } catch { continue; }
      if (stat.mtimeMs < start) continue;
      const prior = state.logs[name] ?? { offset: 0, hostname: null };
      const hostname = prior.hostname ?? parseToolCallLogHostname(fs.readFileSync(file, 'utf8').slice(0, 65536));
      if (hostname === null) { logs[name] = prior; continue; }
      const offset = stat.size < prior.offset ? 0 : prior.offset;
      const content = fs.readFileSync(file, 'utf8').slice(offset);
      const complete = content.lastIndexOf('\n');
      const consumed = complete < 0 ? '' : content.slice(0, complete + 1);
      for (const line of consumed.split('\n')) if (line.includes('tool_result')) { const time = parseToolCallTimeMs(line); if (time !== null && time >= start) (state.toolCallTimesMsByHostname[hostname] ??= []).push(time); }
      logs[name] = { offset: offset + Buffer.byteLength(consumed), hostname };
    }
    state.logs = logs;
    for (const hostname of Object.keys(state.toolCallTimesMsByHostname)) state.toolCallTimesMsByHostname[hostname] = pruneToolCallTimes(state.toolCallTimesMsByHostname[hostname], now.getTime());
    state.capturedAt = now.toISOString();
    const temp = `${path.join(params.dashboardDataDir, TOOL_CALL_STATE_FILE_NAME)}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state)); fs.renameSync(temp, path.join(params.dashboardDataDir, TOOL_CALL_STATE_FILE_NAME));
  } finally { try { fs.unlinkSync(lock); } catch {} }
};
