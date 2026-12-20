export const LAST_OPENED_PROJECT_STORAGE_KEY = 'console-last-opened-project';
export const LAST_OPENED_PROJECT_PATH_STORAGE_KEY =
  'console-last-opened-project-path';

export const readConsoleStartUrlValue = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch (cause) {
    console.warn(`Reading ${key} from local storage failed:`, cause);
    return null;
  }
};

export const writeConsoleStartUrlValue = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch (cause) {
    console.warn(`Writing ${key} to local storage failed:`, cause);
  }
};

export const readConsoleStartUrlValueWhileOffline = (
  key: string,
): string | null =>
  window.navigator.onLine === false ? readConsoleStartUrlValue(key) : null;
