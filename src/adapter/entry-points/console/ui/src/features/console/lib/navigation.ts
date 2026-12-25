import {
  CONSOLE_VERSION_STORAGE_KEY,
  planV1Navigation,
} from './consoleVersionPreference';

export { writeV1HistoryEntry } from './v1HistoryEntry';

export const navigateReplace = (url: string): void => {
  window.location.replace(url);
};

export const navigateAssign = (url: string): void => {
  window.location.assign(url);
};

export const navigatePush = (url: string): void => {
  const plan = planV1Navigation({
    storedValue: window.localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY),
    url,
    method: 'push',
  });
  if (plan.kind === 'redirect') {
    window.location.replace(plan.url);
    return;
  }
  window.history.pushState({}, '', plan.url);
  window.dispatchEvent(new PopStateEvent('popstate'));
};

export const navigateReplaceState = (url: string): void => {
  const plan = planV1Navigation({
    storedValue: window.localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY),
    url,
    method: 'replace',
  });
  if (plan.kind === 'redirect') {
    window.location.replace(plan.url);
    return;
  }
  window.history.replaceState({}, '', plan.url);
  window.dispatchEvent(new PopStateEvent('popstate'));
};
