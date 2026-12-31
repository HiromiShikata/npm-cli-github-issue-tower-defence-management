import { fetchProjectReadmeConfig } from '../lib/consoleApi';

export const CONSOLE_PROJECT_SETTINGS_STORAGE_KEY = 'console-project-settings';

type ConsoleProjectSettingsStorage = Record<string, number>;

const readStoredProjectSettings = (): ConsoleProjectSettingsStorage => {
  try {
    const raw = localStorage.getItem(CONSOLE_PROJECT_SETTINGS_STORAGE_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([, value]) => typeof value === 'number' && Number.isFinite(value),
      ),
    );
  } catch {
    return {};
  }
};

const writeStoredProjectSettings = (
  settings: ConsoleProjectSettingsStorage,
): void => {
  localStorage.setItem(
    CONSOLE_PROJECT_SETTINGS_STORAGE_KEY,
    JSON.stringify(settings),
  );
};

export const prefetchConsoleProjectSettings = async (
  pjcodes: string[],
): Promise<void> => {
  const stored = readStoredProjectSettings();
  await Promise.all(
    pjcodes.map(async (pjcode) => {
      const config = await fetchProjectReadmeConfig(pjcode).catch(() => null);
      if (
        config !== null &&
        config.maximumPreparingIssuesCount !== null &&
        !Object.hasOwn(stored, pjcode)
      ) {
        stored[pjcode] = config.maximumPreparingIssuesCount;
      }
    }),
  );
  writeStoredProjectSettings(stored);
};

export const loadConsoleProjectSettings = (
  pjcodes: string[],
): Record<string, string> => {
  const stored = readStoredProjectSettings();
  return Object.fromEntries(
    pjcodes.map((pjcode) => [
      pjcode,
      Object.hasOwn(stored, pjcode) ? String(stored[pjcode]) : '',
    ]),
  );
};

export const saveConsoleProjectSettings = (
  values: Record<string, string>,
): void => {
  const stored = readStoredProjectSettings();
  for (const [pjcode, value] of Object.entries(values)) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isNaN(parsed) && parsed >= 0) stored[pjcode] = parsed;
  }
  writeStoredProjectSettings(stored);
};
