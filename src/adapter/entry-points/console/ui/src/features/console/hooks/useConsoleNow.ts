import { useCallback, useEffect, useState } from 'react';

const CLOCK_TICK_MS = 1000;
let intervalId: ReturnType<typeof setInterval> | null = null;
const subscribers = new Set<() => void>();

const startClock = (): void => {
  if (intervalId !== null || document.visibilityState === 'hidden') return;
  intervalId = setInterval(() => {
    for (const subscriber of subscribers) subscriber();
  }, CLOCK_TICK_MS);
  for (const subscriber of subscribers) subscriber();
};

const stopClock = (): void => {
  if (intervalId === null) return;
  clearInterval(intervalId);
  intervalId = null;
};

const handleVisibilityChange = (): void => {
  if (document.visibilityState === 'hidden') stopClock();
  else startClock();
};

export const useConsoleNow = (enabled = true): number => {
  const [now, setNow] = useState(() => Date.now());
  const subscriber = useCallback(() => setNow(Date.now()), []);
  useEffect(() => {
    if (!enabled) return;
    subscribers.add(subscriber);
    if (subscribers.size === 1) {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    startClock();
    return () => {
      subscribers.delete(subscriber);
      if (subscribers.size === 0) {
        document.removeEventListener(
          'visibilitychange',
          handleVisibilityChange,
        );
        stopClock();
      }
    };
  }, [enabled, subscriber]);
  return now;
};
