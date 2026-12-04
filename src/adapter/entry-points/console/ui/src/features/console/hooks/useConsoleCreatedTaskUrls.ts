import { useEffect, useState } from 'react';
import { subscribeConsoleCreatedTaskUrl } from '../logic/consoleCreatedTaskUrl';

export const useConsoleCreatedTaskUrls = (): {
  createdTaskUrls: readonly string[];
  dismissCreatedTaskUrl: (url: string) => void;
} => {
  const [createdTaskUrls, setCreatedTaskUrls] = useState<string[]>([]);

  useEffect(() => {
    const unsubscribe = subscribeConsoleCreatedTaskUrl((url) => {
      setCreatedTaskUrls((current) =>
        current.includes(url) ? current : [...current, url],
      );
    });
    return unsubscribe;
  }, []);

  const dismissCreatedTaskUrl = (url: string): void => {
    setCreatedTaskUrls((current) => current.filter((item) => item !== url));
  };

  return { createdTaskUrls, dismissCreatedTaskUrl };
};
