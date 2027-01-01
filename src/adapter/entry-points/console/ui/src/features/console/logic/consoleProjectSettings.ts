import { fetchProjectReadmeConfig } from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';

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
  await Promise.all(
    pjcodes.map(async (pjcode) => {
      const initialStoredValue = readStoredProjectSettings()[pjcode];
      const config = await fetchProjectReadmeConfig(pjcode).catch(() => null);
      if (
        config !== null &&
        config.maximumPreparingIssuesCount !== null
      ) {
        await storeConsoleProjectSettingsServerValue(
          pjcode,
          config.maximumPreparingIssuesCount,
          initialStoredValue === undefined ? null : initialStoredValue,
        );
      }
    }),
  );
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

const hasPendingProjectSettingsAction = async (pjcode: string): Promise<boolean> =>
  (await durableSubmitQueueStore.listActions()).some((action) => {
    const projectSettingsAction = action as {
      pjcode?: string;
      maximumPreparingIssuesCount?: number;
    };
    const stored = readStoredProjectSettings();
    return (
      action.projectItemId === `project-settings:${pjcode}` &&
      projectSettingsAction.pjcode === pjcode &&
      stored[pjcode] === projectSettingsAction.maximumPreparingIssuesCount
    );
  });

export const storeConsoleProjectSettingsServerValue = async (
  pjcode: string,
  value: number,
  expectedStoredValue: number | null = null,
): Promise<boolean> => {
  if (await hasPendingProjectSettingsAction(pjcode)) return false;
  const stored = readStoredProjectSettings();
  if (
    (expectedStoredValue === null
      ? Object.hasOwn(stored, pjcode)
      : stored[pjcode] !== expectedStoredValue)
  ) {
    return false;
  }
  stored[pjcode] = value;
  writeStoredProjectSettings(stored);
  return true;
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
