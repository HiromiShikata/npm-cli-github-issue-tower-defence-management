import { randomUUID } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { ConsoleTimeTrackingSettings } from '../../../../../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const parseConsoleV2TimerSettings = (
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

const timerSettingsFilePath = (consoleDataOutputDir: string): string =>
  path.join(consoleDataOutputDir, 'timer-settings.json');

const readTextFile = (filePath: string): string | null => {
  try {
    if (!fs.statSync(filePath).isFile()) {
      return null;
    }
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
};

export const readConsoleV2TimerSettings = (
  consoleDataOutputDir: string,
): ConsoleTimeTrackingSettings | null => {
  const raw = readTextFile(timerSettingsFilePath(consoleDataOutputDir));
  return raw === null ? null : parseConsoleV2TimerSettings(raw);
};

export const writeConsoleV2TimerSettings = (
  consoleDataOutputDir: string,
  settings: ConsoleTimeTrackingSettings,
): void => {
  const filePath = timerSettingsFilePath(consoleDataOutputDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(settings));
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    fs.rmSync(temporaryPath, { force: true });
    throw error;
  }
};

export const createConsoleV2TimerSettingsStore = (
  consoleDataOutputDir: string | null | undefined,
):
  | {
      read: () => ConsoleTimeTrackingSettings | null;
      write: (settings: ConsoleTimeTrackingSettings) => void;
    }
  | undefined =>
  consoleDataOutputDir === null || consoleDataOutputDir === undefined
    ? undefined
    : {
        read: () => readConsoleV2TimerSettings(consoleDataOutputDir),
        write: (settings) =>
          writeConsoleV2TimerSettings(consoleDataOutputDir, settings),
      };
