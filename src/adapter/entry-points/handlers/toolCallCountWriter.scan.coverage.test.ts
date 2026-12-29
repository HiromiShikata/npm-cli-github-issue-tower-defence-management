import fs from 'fs';
import os from 'os';
import path from 'path';
import { TOOL_CALL_WINDOW_MS } from '../../../domain/usecases/dashboard/CountToolCallsUseCase';
import {
  TOOL_CALL_STATE_FILE_NAME,
  parseToolCallLogHostname,
  readToolCallState,
  writeToolCallCounts,
} from './toolCallCountWriter';

const now = new Date('2026-12-29T09:00:00.000Z');
const nowMs = now.getTime();
const iso = (offsetMs: number): string =>
  new Date(nowMs + offsetMs).toISOString();
const toolLine = (offsetMs: number): string =>
  JSON.stringify({ type: 'tool_result', timestamp: iso(offsetMs) });
const logLine = (hostname: string): string =>
  `aw phase log-opened 1 ${hostname}\n`;

describe('tool-call log scanning', () => {
  let logDirectory: string;
  let dashboardDataDir: string;

  beforeEach(() => {
    logDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-logs-'));
    dashboardDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-data-'));
  });

  afterEach(() => {
    fs.rmSync(logDirectory, { recursive: true, force: true });
    fs.rmSync(dashboardDataDir, { recursive: true, force: true });
  });

  const writeLog = (
    name: string,
    text: string,
    mtimeMs = nowMs - 60_000,
  ): string => {
    const filePath = path.join(logDirectory, name);
    fs.writeFileSync(filePath, text);
    fs.utimesSync(filePath, new Date(mtimeMs), new Date(mtimeMs));
    return filePath;
  };

  const counts = (hostname: string): number[] => {
    const state = readToolCallState(dashboardDataDir);
    return state?.toolCallTimesMsByHostname[hostname] ?? [];
  };

  it('counts only complete in-window lines and resumes from the saved offset', async () => {
    const filePath = writeLog(
      'alpha.log',
      logLine('alpha.example.com') +
        toolLine(-TOOL_CALL_WINDOW_MS - 1) +
        '\n' +
        toolLine(-TOOL_CALL_WINDOW_MS) +
        '\n' +
        toolLine(-1) +
        '\n' +
        toolLine(-2),
    );
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    expect(counts('alpha.example.com')).toEqual([
      nowMs - TOOL_CALL_WINDOW_MS,
      nowMs - 1,
    ]);

    fs.appendFileSync(filePath, '\n' + toolLine(-3) + '\n');
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    expect(counts('alpha.example.com')).toEqual([
      nowMs - TOOL_CALL_WINDOW_MS,
      nowMs - 1,
      nowMs - 2,
      nowMs - 3,
    ]);
  });

  it('counts a line only after its newline arrives and restarts a truncated log', async () => {
    const filePath = writeLog(
      'beta.log',
      logLine('beta.example.com') + toolLine(-1),
    );
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    expect(counts('beta.example.com')).toEqual([]);

    fs.appendFileSync(filePath, '\n');
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    expect(counts('beta.example.com')).toEqual([nowMs - 1]);

    fs.writeFileSync(filePath, logLine('beta.example.com'));
    fs.utimesSync(filePath, now, now);
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    expect(counts('beta.example.com')).toEqual([nowMs - 1]);

    fs.appendFileSync(filePath, toolLine(-2) + '\n');
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    expect(counts('beta.example.com')).toEqual([nowMs - 1, nowMs - 2]);
  });

  it('keeps counts for removed logs and separates hostnames while ignoring unknown logs', async () => {
    const alpha = writeLog(
      'alpha.log',
      logLine('alpha.example.com') + toolLine(-1) + '\n',
    );
    writeLog('beta.log', logLine('beta.example.com') + toolLine(-2) + '\n');
    writeLog('unknown.log', toolLine(-3) + '\n');
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    fs.rmSync(alpha);
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    expect(counts('alpha.example.com')).toEqual([nowMs - 1]);
    expect(counts('beta.example.com')).toEqual([nowMs - 2]);
    expect(counts('')).toEqual([]);
  });

  it('does not read an old log and respects a held or expired lock', async () => {
    const oldPath = writeLog(
      'old.log',
      logLine('old.example.com') + toolLine(-1) + '\n',
      nowMs - TOOL_CALL_WINDOW_MS - 1,
    );
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    expect(fs.existsSync(oldPath)).toBe(true);
    expect(
      readToolCallState(dashboardDataDir)?.logs['old.log'],
    ).toBeUndefined();

    const statePath = path.join(dashboardDataDir, TOOL_CALL_STATE_FILE_NAME);
    const stateBeforeHeldLock = fs.readFileSync(statePath, 'utf8');
    const lockPath = path.join(dashboardDataDir, 'tool-call-state.lock');
    fs.writeFileSync(lockPath, 'held');
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    expect(fs.readFileSync(statePath, 'utf8')).toBe(stateBeforeHeldLock);

    fs.utimesSync(
      lockPath,
      new Date(nowMs - 121_000),
      new Date(nowMs - 121_000),
    );
    await writeToolCallCounts({ dashboardDataDir, logDirectory, now });
    expect(readToolCallState(dashboardDataDir)).not.toBeNull();
  });

  it('keeps the last log-opened hostname and exposes the state filename contract', () => {
    expect(
      parseToolCallLogHostname(
        'aw phase log-opened 1 first.example.com\nordinary\naw phase log-opened 2 last.example.com\n',
      ),
    ).toBe('last.example.com');
    expect(TOOL_CALL_STATE_FILE_NAME).toBe('tool-call-state.json');
  });
});
