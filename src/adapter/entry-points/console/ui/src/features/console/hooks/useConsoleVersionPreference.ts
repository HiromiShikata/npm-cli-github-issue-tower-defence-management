import { useEffect, useState } from 'react';
import {
  buildV2ConsoleTabPath,
  CONSOLE_VERSION_STORAGE_KEY,
  type ConsoleVersion,
  parseStoredConsoleVersion,
} from '../lib/consoleVersionPreference';
import type { ConsoleTabName } from '../logic/types';

export type ConsoleVersionPreference = {
  selectedVersion: ConsoleVersion;
  selectVersion: (
    version: ConsoleVersion,
    target: { pjcode: string; tabName: ConsoleTabName },
  ) => void;
};

export const useConsoleVersionPreference = (): ConsoleVersionPreference => {
  const [selectedVersion, setSelectedVersion] = useState<ConsoleVersion>('v1');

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
    window.localStorage.setItem(CONSOLE_VERSION_STORAGE_KEY, version);
    setSelectedVersion(version);
    if (version === 'v2') {
      window.location.assign(buildV2ConsoleTabPath(target));
    }
  };

  return { selectedVersion, selectVersion };
};
