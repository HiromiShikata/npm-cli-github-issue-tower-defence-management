import * as fs from 'fs';
import * as path from 'path';
import type { ConsoleTimeTrackingSettings } from '../../../../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const timerSettingsFilePath = (consoleDataOutputDir: string): string =>
  path.join(consoleDataOutputDir, 'timer-settings.json');

const parseConsoleTimerSettings = (
  raw: string,
): ConsoleTimeTrackingSettings | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.timerMode !== 'boolean') return null;
  if (!isRecord(parsed.projectMinutes)) return null;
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

const readFile = (filePath: string): string | null => {
  try {
    if (!fs.statSync(filePath).isFile()) return null;
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
};

const writeFileAtomically = (filePath: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(value));
  fs.renameSync(temporaryPath, filePath);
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
