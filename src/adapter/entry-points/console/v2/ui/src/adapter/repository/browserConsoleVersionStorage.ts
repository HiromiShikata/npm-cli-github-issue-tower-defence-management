import { CONSOLE_VERSION_STORAGE_KEY } from '../../domain/ConsoleVersion';

export const readStoredConsoleVersionValue = (): string | null =>
  window.localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY);

export const writeStoredConsoleVersionValue = (value: string): void => {
  window.localStorage.setItem(CONSOLE_VERSION_STORAGE_KEY, value);
};
