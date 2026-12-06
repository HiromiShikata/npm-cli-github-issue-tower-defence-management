import { useEffect, useState } from 'react';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from '../lib/consoleRequestPriorityGate';
import type { ResourceCache } from '../lib/resourceCache';
import { startLoadWithNetworkRetry } from './networkRetryingLoad';

export type ConsoleResourceState<T> = {
  data: T;
  isLoading: boolean;
  error: string | null;
};

export const useConsoleResource = <T>(
  cache: ResourceCache<T>,
  key: string | null,
  url: string | null,
  fallback: T,
  priorityGate: ConsoleRequestPriorityGate = sharedConsoleRequestPriorityGate,
): ConsoleResourceState<T> => {
  const cached = key !== null ? cache.peek(key) : undefined;
  const [data, setData] = useState<T>(cached ?? fallback);
  const [isLoading, setIsLoading] = useState<boolean>(
    key !== null && cached === undefined,
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (key === null || url === null) {
      return;
    }
    const existing = cache.peek(key);
    if (existing !== undefined) {
      setData(existing);
      setIsLoading(false);
      setError(null);
      return;
    }
    setIsLoading(true);
    setError(null);
    let stopped = false;
    let networkSettled = false;
    let localCopyShown = false;
    void cache.readLocal(url).then((localCopy) => {
      if (stopped || networkSettled || localCopy === undefined) {
        return;
      }
      localCopyShown = true;
      setData(localCopy);
      setError(null);
      setIsLoading(false);
    });
    const retrying = startLoadWithNetworkRetry<T>({
      load: () => priorityGate.runForeground(() => cache.load(key, url)),
      onSuccess: (value) => {
        networkSettled = true;
        setData(value);
        setError(null);
        setIsLoading(false);
      },
      onFailure: (cause) => {
        if (localCopyShown) {
          console.warn(
            'Failed to refresh a resource; the stored copy stays shown:',
            cause,
          );
          return;
        }
        setError(cause instanceof Error ? cause.message : String(cause));
        setIsLoading(false);
      },
    });
    return () => {
      stopped = true;
      retrying.stop();
    };
  }, [cache, key, url, priorityGate]);

  return { data, isLoading, error };
};
