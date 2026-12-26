import { useCallback, useState } from 'react';
import {
  type ConsoleDeviceSettings,
  readConsoleDeviceSettings,
  writeConsoleDeviceSettings,
} from '../../../../adapter/repository/browserConsoleDeviceSettingsStorage';

export const useConsoleDeviceSettings = () => {
  const storage: Pick<Storage, 'getItem' | 'setItem'> =
    typeof window === 'undefined'
      ? {
          getItem: (_key: string) => null,
          setItem: (_key: string, _value: string) => undefined,
        }
      : window.localStorage;
  const [settings, setSettings] = useState<ConsoleDeviceSettings>(() =>
    readConsoleDeviceSettings(storage),
  );
  const saveSettings = useCallback(
    (nextSettings: ConsoleDeviceSettings) => {
      writeConsoleDeviceSettings(storage, nextSettings);
      setSettings(nextSettings);
    },
    [storage],
  );

  return { settings, saveSettings };
};
