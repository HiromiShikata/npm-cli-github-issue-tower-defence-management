import { useEffect, useState } from 'react';
import { isConsoleServerSideFailure } from '../lib/consoleApi';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from '../lib/consoleRequestPriorityGate';
import type { ResourceCache } from '../lib/resourceCache';
import { startLoadWithNetworkRetry } from './networkRetryingLoad';

export type ConsoleResourceState<T> = {
  data: T;
  isLoading: boolean;
  isReadingStoredCopy: boolean;
  error: string | null;
  isUnconfirmedCopy: boolean;
};

export const useConsoleResource = <T>(
  cache: ResourceCache<T>,
  key: string | null,
  url: string | null,
  fallback: T,
  priorityGate: ConsoleRequestPriorityGate = sharedConsoleRequestPriorityGate,
  reuseInMemoryCopy: boolean = false,
  onSuccess?: (value: T) => void,
): ConsoleResourceState<T> => {
  const cached = key !== null ? cache.peek(key) : undefined;
  const [data, setData] = useState<T>(cached ?? fallback);
  const [isLoading, setIsLoading] = useState<boolean>(
    key !== null && cached === undefined,
  );
  const [isReadingStoredCopy, setIsReadingStoredCopy] = useState<boolean>(
    key !== null && cached === undefined,
  );
  const [error, setError] = useState<string | null>(null);
  const [isUnconfirmedCopy, setIsUnconfirmedCopy] = useState<boolean>(false);
  const [previousResource, setPreviousResource] = useState<{
    cache: ResourceCache<T>;
    key: string | null;
    url: string | null;
  }>({ cache, key, url });
  const resourceChanged =
    previousResource.cache !== cache ||
    previousResource.key !== key ||
    previousResource.url !== url;
  if (resourceChanged) {
    setPreviousResource({ cache, key, url });
    const nextCached = key !== null ? cache.peek(key) : undefined;
    setData(nextCached ?? fallback);
    setIsLoading(key !== null && nextCached === undefined);
    setIsReadingStoredCopy(key !== null && nextCached === undefined);
    setError(null);
    setIsUnconfirmedCopy(nextCached !== undefined);
  }

  useEffect(() => {
    if (key === null || url === null) {
      return;
    }
    const existing = cache.peek(key);
    if (
      reuseInMemoryCopy &&
      existing !== undefined &&
      !cache.wasServedFromLocalCopy(url)
    ) {
      setData(existing);
      setIsLoading(false);
      setIsReadingStoredCopy(false);
      setError(null);
      setIsUnconfirmedCopy(cache.wasServedFromLocalCopy(url));
      return;
    }
    if (existing !== undefined) {
      setData(existing);
    }
    setIsLoading(existing === undefined);
    setIsReadingStoredCopy(existing === undefined);
    setError(null);
    setIsUnconfirmedCopy(existing !== undefined);
    let stopped = false;
    let networkSettled = false;
    let localCopyShown = false;
    let networkFailure: unknown;
    let refreshFailedOnServer = false;
    let retrying: ReturnType<typeof startLoadWithNetworkRetry<T>> | undefined;
    const unsubscribeFromSeed = cache.subscribeToRefreshed((changedKey) => {
      if (changedKey !== key) return;
      const seeded = cache.peek(key);
      if (seeded === undefined) return;
      setData(seeded);
      setIsLoading(false);
      setIsReadingStoredCopy(false);
      setError(null);
      networkSettled = true;
      setIsUnconfirmedCopy(cache.wasServedFromLocalCopy(url));
    });
    const unsubscribeFromRefreshFailure = cache.subscribeToRefreshFailed(
      (changedKey) => {
        if (changedKey !== key || stopped) return;
        setIsUnconfirmedCopy(true);
        setError(null);
        retrying?.retryAfterFailure();
      },
    );
    if (existing === undefined) {
      void cache.readLocal(url).then((localCopy) => {
        if (stopped) {
          return;
        }
        setIsReadingStoredCopy(false);
        if (networkSettled) {
          return;
        }
        if (localCopy === undefined) {
          if (networkFailure !== undefined) {
            setError(
              networkFailure instanceof Error
                ? networkFailure.message
                : String(networkFailure),
            );
          }
          return;
        }
        localCopyShown = true;
        cache.seedLocal(key, url, localCopy);
        setData(localCopy);
        setError(null);
        setIsUnconfirmedCopy(true);
        setIsLoading(false);
        if (networkFailure !== undefined) {
          console.warn(
            'Failed to refresh a resource; the stored copy stays shown:',
            networkFailure,
          );
          setError(
            networkFailure instanceof Error &&
              networkFailure.message === 'offline'
              ? networkFailure.message
              : null,
          );
        }
        if (refreshFailedOnServer) {
          retrying?.retryAfterFailure();
        }
      });
    }
    retrying = startLoadWithNetworkRetry<T>({
      load: () =>
        priorityGate.runForeground(() =>
          reuseInMemoryCopy
            ? cache.refreshOrJoinPrefetch(key, url)
            : cache.refresh(key, url),
        ),
      isUnconfirmedValue: () =>
        cache.wasServedFromLocalCopy(url) && !localCopyShown,
      isRetryableFailure: (cause) =>
        isConsoleServerSideFailure(cause) &&
        (existing !== undefined || localCopyShown),
      onSuccess: (value) => {
        networkSettled = true;
        setIsReadingStoredCopy(false);
        setData((current) =>
          JSON.stringify(current) === JSON.stringify(value) ? current : value,
        );
        setError(null);
        setIsUnconfirmedCopy(cache.wasServedFromLocalCopy(url));
        setIsLoading(false);
        onSuccess?.(value);
      },
      onFailure: (cause) => {
        networkFailure = cause;
        setIsReadingStoredCopy(false);
        refreshFailedOnServer = isConsoleServerSideFailure(cause);
        if (existing !== undefined) {
          setData(existing);
          setError(null);
          setIsUnconfirmedCopy(true);
        } else if (localCopyShown) {
          console.warn(
            'Failed to refresh a resource; the stored copy stays shown:',
            cause,
          );
          setError(
            cause instanceof Error && cause.message === 'offline'
              ? cause.message
              : null,
          );
          setIsUnconfirmedCopy(true);
        } else {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
        setIsLoading(false);
      },
    });
    return () => {
      stopped = true;
      unsubscribeFromSeed();
      unsubscribeFromRefreshFailure();
      retrying.stop();
    };
  }, [cache, key, url, priorityGate, reuseInMemoryCopy, onSuccess]);

  return { data, isLoading, isReadingStoredCopy, error, isUnconfirmedCopy };
};
