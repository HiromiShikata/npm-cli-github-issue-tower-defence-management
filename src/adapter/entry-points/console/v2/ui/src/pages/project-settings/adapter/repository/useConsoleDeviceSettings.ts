import { useCallback, useState } from 'react';
import {
  type ConsoleDeviceSettings,
  readConsoleDeviceSettings,
  writeConsoleDeviceSettings,
} from '../../../../adapter/repository/browserConsoleDeviceSettingsStorage';

export const useConsoleDeviceSettings = () => {
  const [settings, setSettings] = useState<ConsoleDeviceSettings>(() =>
    readConsoleDeviceSettings(window.localStorage),
  );
  const saveSettings = useCallback((nextSettings: ConsoleDeviceSettings) => {
    writeConsoleDeviceSettings(window.localStorage, nextSettings);
    setSettings(nextSettings);
  }, []);

  return { settings, saveSettings };
};
