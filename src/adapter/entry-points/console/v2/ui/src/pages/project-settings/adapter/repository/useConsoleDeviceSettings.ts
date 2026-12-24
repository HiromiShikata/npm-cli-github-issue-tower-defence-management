import { useCallback, useState } from 'react';
import {
  type ConsoleDeviceSettings,
  readConsoleDeviceSettings,
  writeConsoleDeviceSettings,
} from '../../../../adapter/repository/browserConsoleDeviceSettingsStorage';

export const useConsoleDeviceSettings = () => {
  const [settings] = useState<ConsoleDeviceSettings>(() =>
    readConsoleDeviceSettings(window.localStorage),
  );
  const saveSettings = useCallback((nextSettings: ConsoleDeviceSettings) => {
    writeConsoleDeviceSettings(window.localStorage, nextSettings);
  }, []);

  return { settings, saveSettings };
};
