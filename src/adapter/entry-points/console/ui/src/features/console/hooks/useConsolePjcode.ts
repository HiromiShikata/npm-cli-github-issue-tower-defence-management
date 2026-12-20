import { useEffect, useState } from 'react';
import {
  LAST_OPENED_PROJECT_STORAGE_KEY,
  readConsoleStartUrlValueWhileOffline,
  writeConsoleStartUrlValue,
} from '../lib/consoleStartUrlStorage';

export const parsePjcodeFromPath = (pathname: string): string | null => {
  const segments = pathname.split('/').filter((segment) => segment.length > 0);
  if (segments.length < 2 || segments[0] !== 'projects') {
    return null;
  }
  const pjcode = segments[1];
  if (pjcode.length === 0) {
    return null;
  }
  return pjcode;
};

export const useConsolePjcode = (): string | null => {
  const [pjcode, setPjcode] = useState<string | null>(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    const fromPath = parsePjcodeFromPath(window.location.pathname);
    if (fromPath !== null) {
      writeConsoleStartUrlValue(LAST_OPENED_PROJECT_STORAGE_KEY, fromPath);
      return fromPath;
    }
    return readConsoleStartUrlValueWhileOffline(
      LAST_OPENED_PROJECT_STORAGE_KEY,
    );
  });

  useEffect(() => {
    const sync = (): void => {
      const fromPath = parsePjcodeFromPath(window.location.pathname);
      if (fromPath !== null) {
        writeConsoleStartUrlValue(LAST_OPENED_PROJECT_STORAGE_KEY, fromPath);
        setPjcode(fromPath);
        return;
      }
      setPjcode(
        readConsoleStartUrlValueWhileOffline(LAST_OPENED_PROJECT_STORAGE_KEY),
      );
    };
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('popstate', sync);
    };
  }, []);

  return pjcode;
};
