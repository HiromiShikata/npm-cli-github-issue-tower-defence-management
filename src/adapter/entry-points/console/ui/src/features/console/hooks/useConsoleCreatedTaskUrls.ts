import { useEffect, useRef, useState } from 'react';
import {
  CREATED_TASK_TOAST_DISPLAY_MS,
  subscribeConsoleCreatedTaskUrl,
} from '../logic/consoleCreatedTaskUrl';

export const useConsoleCreatedTaskUrls = (): {
  createdTaskUrls: readonly string[];
  dismissCreatedTaskUrl: (url: string) => void;
} => {
  const [createdTaskUrls, setCreatedTaskUrls] = useState<string[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  useEffect(() => {
    const timers = timersRef.current;
    const unsubscribe = subscribeConsoleCreatedTaskUrl((url) => {
      if (timers.has(url)) {
        return;
      }
      timers.set(
        url,
        setTimeout(() => {
          timers.delete(url);
          setCreatedTaskUrls((current) =>
            current.filter((item) => item !== url),
          );
        }, CREATED_TASK_TOAST_DISPLAY_MS),
      );
      setCreatedTaskUrls((current) =>
        current.includes(url) ? current : [...current, url],
      );
    });
    return () => {
      unsubscribe();
      timers.forEach((timer) => {
        clearTimeout(timer);
      });
      timers.clear();
    };
  }, []);

  const dismissCreatedTaskUrl = (url: string): void => {
    const timer = timersRef.current.get(url);
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timersRef.current.delete(url);
    setCreatedTaskUrls((current) => current.filter((item) => item !== url));
  };

  return { createdTaskUrls, dismissCreatedTaskUrl };
};
