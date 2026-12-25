import { CONSOLE_TABS, type ConsoleTabName } from '../logic/types';

export const CONSOLE_VERSION_STORAGE_KEY = 'tdpm-console-version';

export type ConsoleVersion = 'v1' | 'v2';

export const parseStoredConsoleVersion = (raw: string | null): ConsoleVersion =>
  raw === 'v2' ? 'v2' : 'v1';

export const buildV2ConsoleTabPath = ({
  pjcode,
  tabName,
}: {
  pjcode: string;
  tabName: ConsoleTabName;
}): string => `/v2/projects/${encodeURIComponent(pjcode)}/${tabName}`;

export const selectConsoleVersion = (
  dependencies: {
    writeStoredValue: (value: string) => void;
    navigateTo: (path: string) => void;
  },
  input: { version: ConsoleVersion; pjcode: string; tabName: ConsoleTabName },
): void => {
  dependencies.writeStoredValue(input.version);
  if (input.version === 'v2') {
    dependencies.navigateTo(buildV2ConsoleTabPath(input));
  }
};

export const parseConsoleTabPath = (
  pathname: string,
): { pjcode: string; tabName: ConsoleTabName } | null => {
  const match = /^\/projects\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (match === null) return null;

  const tabName = match[2];
  if (!CONSOLE_TABS.some((tab) => tab.name === tabName)) return null;

  try {
    return { pjcode: decodeURIComponent(match[1]), tabName: tabName as ConsoleTabName };
  } catch {
    return null;
  }
};

export const decideConsoleVersionStartupRedirect = ({
  storedValue,
  pathname,
}: {
  storedValue: string | null;
  pathname: string;
}): string | null => {
  const tabPath = parseConsoleTabPath(pathname);
  if (parseStoredConsoleVersion(storedValue) !== 'v2' || tabPath === null) {
    return null;
  }
  return buildV2ConsoleTabPath(tabPath);
};
