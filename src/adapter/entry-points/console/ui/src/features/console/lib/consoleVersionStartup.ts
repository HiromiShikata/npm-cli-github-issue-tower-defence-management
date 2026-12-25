import {
  CONSOLE_VERSION_STORAGE_KEY,
  decideConsoleVersionStartupRedirect,
} from './consoleVersionPreference';

export const redirectToStoredConsoleVersion = (win: {
  localStorage: Storage;
  location: Location;
}): boolean => {
  const path = decideConsoleVersionStartupRedirect({
    storedValue: win.localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY),
    pathname: win.location.pathname,
  });
  if (path === null) return false;
  win.location.replace(path);
  return true;
};
