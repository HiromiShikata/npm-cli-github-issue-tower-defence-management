import {
  CONSOLE_VERSION_STORAGE_KEY,
  planV1Navigation,
} from './consoleVersionPreference';

export const writeV1HistoryEntry = (
  method: 'push' | 'replace',
  url: string,
): void => {
  const plan = planV1Navigation({
    storedValue: window.localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY),
    url,
    method,
  });
  if (plan.kind === 'redirect') {
    window.location.replace(plan.url);
    return;
  }
  if (plan.method === 'push') {
    window.history.pushState({}, '', plan.url);
    return;
  }
  window.history.replaceState({}, '', plan.url);
};
