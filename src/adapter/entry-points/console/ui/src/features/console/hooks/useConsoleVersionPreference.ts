import { useEffect, useState } from 'react';
import {
  CONSOLE_VERSION_STORAGE_KEY,
  type ConsoleVersion,
  parseStoredConsoleVersion,
  selectConsoleVersion,
} from '../lib/consoleVersionPreference';
import type { ConsoleTabName } from '../logic/types';

export type ConsoleVersionPreference = {
  selectedVersion: ConsoleVersion;
  selectVersion: (
    version: ConsoleVersion,
    target: { pjcode: string; tabName: ConsoleTabName },
  ) => void;
};

export const useConsoleVersionPreference = (
  navigateTo?: (path: string) => void,
): ConsoleVersionPreference => {
  const [selectedVersion, setSelectedVersion] = useState<ConsoleVersion>('v1');
  const resolvedNavigateTo = navigateTo ?? ((path: string) => window.location.assign(path));

  useEffect(() => {
    setSelectedVersion(
      parseStoredConsoleVersion(
        window.localStorage.getItem(CONSOLE_VERSION_STORAGE_KEY),
      ),
    );
  }, []);

  const selectVersion = (
    version: ConsoleVersion,
    target: { pjcode: string; tabName: ConsoleTabName },
  ): void => {
    selectConsoleVersion(
      {
        writeStoredValue: (value) =>
          window.localStorage.setItem(CONSOLE_VERSION_STORAGE_KEY, value),
        navigateTo: resolvedNavigateTo,
      },
      { ...target, version },
    );
    setSelectedVersion(version);
  };

  return { selectedVersion, selectVersion };
};
