import { useCallback, useState } from 'react';
import {
  readConsoleDeviceSettings,
  writeConsoleDeviceSettings,
} from '../../../../adapter/repository/browserConsoleDeviceSettingsStorage';
import type { ConsoleDeviceSettings } from '../../../../domain/ConsoleDeviceSettings';

export const useConsoleDeviceSettings = () => {
  const [settings] = useState<ConsoleDeviceSettings>(() =>
    readConsoleDeviceSettings(window.localStorage),
  );
  const saveSettings = useCallback((nextSettings: ConsoleDeviceSettings) => {
    writeConsoleDeviceSettings(window.localStorage, nextSettings);
  }, []);

  return { settings, saveSettings };
};
