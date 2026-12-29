import { useEffect, useState } from 'react';
import {
  fetchConsoleUnwrittenOperations,
  type ConsoleUnwrittenOperation,
} from '../lib/consoleApi';

export const useConsoleUnwrittenOperations =
  (): ConsoleUnwrittenOperation[] => {
    const [operations, setOperations] = useState<ConsoleUnwrittenOperation[]>(
      [],
    );
    useEffect(() => {
      let active = true;
      let polling = false;
      const poll = async () => {
        if (polling) return;
        polling = true;
        try {
          const next = await fetchConsoleUnwrittenOperations();
          if (active) setOperations(next);
        } catch {
          return;
        } finally {
          polling = false;
        }
      };
      void poll();
      const timer = setInterval(() => void poll(), 5000);
      return () => {
        active = false;
        clearInterval(timer);
      };
    }, []);
    return operations;
  };
