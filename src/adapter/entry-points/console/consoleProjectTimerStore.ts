import * as fs from 'fs';
import * as path from 'path';
import type { ConsoleTimeTrackingSettings } from '../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase';

export type ProjectTimerData = {
  startedAt: string;
  durationSeconds: number;
};

export type ConsoleTimeTrackingSelectionState = {
  selection: {
    project: string;
    activity: 'work' | 'meeting';
    since: string;
  } | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const timerFilePath = (consoleDataOutputDir: string, pjcode: string): string =>
  path.join(consoleDataOutputDir, pjcode, 'timer.json');

const timerSettingsFilePath = (consoleDataOutputDir: string): string =>
  path.join(consoleDataOutputDir, 'timer-settings.json');

const selectionStateFilePath = (consoleDataOutputDir: string): string =>
  path.join(consoleDataOutputDir, 'console-time-tracking-selection.json');

const parseTimerData = (raw: string): ProjectTimerData | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  if (
    typeof parsed.startedAt !== 'string' ||
    typeof parsed.durationSeconds !== 'number' ||
    parsed.durationSeconds <= 0
  ) {
    return null;
  }
  if (isNaN(new Date(parsed.startedAt).getTime())) {
    return null;
  }
  return {
    startedAt: parsed.startedAt,
    durationSeconds: parsed.durationSeconds,
  };
};

const parseConsoleTimerSettings = (
  raw: string,
): ConsoleTimeTrackingSettings | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.timerMode !== 'boolean') {
    return null;
  }
  if (!isRecord(parsed.projectMinutes)) {
    return null;
  }
  const projectMinutes: Record<string, number> = {};
  for (const [pjcode, minutes] of Object.entries(parsed.projectMinutes)) {
    if (
      typeof minutes !== 'number' ||
      !Number.isInteger(minutes) ||
      minutes < 0
    ) {
      return null;
    }
    projectMinutes[pjcode] = minutes;
  }
  return { timerMode: parsed.timerMode, projectMinutes };
};

const parseSelectionState = (
  raw: string,
): ConsoleTimeTrackingSelectionState | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !('selection' in parsed)) {
    return null;
  }
  if (parsed.selection === null) {
    return { selection: null };
  }
  if (!isRecord(parsed.selection)) {
    return null;
  }
  const selection = parsed.selection;
  if (
    typeof selection.project !== 'string' ||
    (selection.activity !== 'work' && selection.activity !== 'meeting') ||
    typeof selection.since !== 'string'
  ) {
    return null;
  }
  return {
    selection: {
      project: selection.project,
      activity: selection.activity,
      since: selection.since,
    },
  };
};

const readFile = (filePath: string): string | null => {
  try {
    if (!fs.statSync(filePath).isFile()) {
      return null;
    }
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
};

const writeFileAtomically = (filePath: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(value));
  fs.renameSync(tmpPath, filePath);
};

export const readProjectTimer = (
  consoleDataOutputDir: string,
  pjcode: string,
): ProjectTimerData | null => {
  const filePath = timerFilePath(consoleDataOutputDir, pjcode);
  let raw: string;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return null;
    }
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
  return parseTimerData(raw);
};

export const writeProjectTimer = (
  consoleDataOutputDir: string,
  pjcode: string,
  timer: ProjectTimerData,
): void => {
  const filePath = timerFilePath(consoleDataOutputDir, pjcode);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(timer));
  fs.renameSync(tmpPath, filePath);
};

export const deleteProjectTimer = (
  consoleDataOutputDir: string,
  pjcode: string,
): void => {
  const filePath = timerFilePath(consoleDataOutputDir, pjcode);
  fs.rmSync(filePath, { force: true });
};

export const readConsoleTimerSettings = (
  consoleDataOutputDir: string,
): ConsoleTimeTrackingSettings | null => {
  const raw = readFile(timerSettingsFilePath(consoleDataOutputDir));
  return raw === null ? null : parseConsoleTimerSettings(raw);
};

export const writeConsoleTimerSettings = (
  consoleDataOutputDir: string,
  settings: ConsoleTimeTrackingSettings,
): void => {
  writeFileAtomically(timerSettingsFilePath(consoleDataOutputDir), settings);
};

export const readConsoleTimeTrackingSelectionState = (
  consoleDataOutputDir: string,
): ConsoleTimeTrackingSelectionState | null => {
  const raw = readFile(selectionStateFilePath(consoleDataOutputDir));
  return raw === null ? null : parseSelectionState(raw);
};

export const writeConsoleTimeTrackingSelectionState = (
  consoleDataOutputDir: string,
  state: ConsoleTimeTrackingSelectionState,
): void => {
  writeFileAtomically(selectionStateFilePath(consoleDataOutputDir), state);
};
