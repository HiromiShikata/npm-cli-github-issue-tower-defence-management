import { useEffect, useState } from 'react';

const CLOCK_TICK_MS = 1000;

export const useConsoleNow = (enabled: boolean): number => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;
    let intervalId: ReturnType<typeof setInterval> | null = null;
    const start = (): void => {
      if (intervalId !== null) return;
      setNow(Date.now());
      intervalId = setInterval(() => {
        setNow(Date.now());
      }, CLOCK_TICK_MS);
    };
    const stop = (): void => {
      if (intervalId === null) return;
      clearInterval(intervalId);
      intervalId = null;
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') stop();
      else start();
    };
    if (document.visibilityState !== 'hidden') start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stop();
    };
  }, [enabled]);

  return now;
};
