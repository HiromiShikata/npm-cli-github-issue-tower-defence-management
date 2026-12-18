import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';

export const useConsoleNow = (enabled: boolean): number => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;
    const intervalId = setInterval(() => {
      flushSync(() => setNow(Date.now()));
    }, 1000);
    return () => clearInterval(intervalId);
  }, [enabled]);

  return now;
};
