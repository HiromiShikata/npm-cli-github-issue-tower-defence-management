import { useEffect, useState } from 'react';
export const useConsoleOfflineFirstSync = (input: {
  pjcode: string;
  loadCachedLists: () => Promise<Record<string, unknown[]>>;
  loadCachedDetails: () => Promise<Record<string, object>>;
  fetchList: () => Promise<unknown>;
}) => {
  const [state, setState] = useState({
    lists: {} as Record<string, unknown[]>,
    details: {} as Record<string, object>,
    isLoading: true,
    isOffline: false,
    isStale: false,
    message: '' as string,
    error: undefined as (Error & { retryable?: boolean }) | undefined,
  });
  useEffect(() => {
    let active = true;
    void Promise.all([input.loadCachedLists(), input.loadCachedDetails()])
      .then(([lists, details]) => {
        if (active)
          setState((current) => ({
            ...current,
            lists,
            details,
            isLoading: false,
          }));
      })
      .catch((error: unknown) => {
        const value = error instanceof Error ? error : new Error(String(error));
        if (active)
          setState((current) => ({
            ...current,
            isLoading: false,
            error: value,
          }));
      });
    return () => {
      active = false;
    };
  }, [input.loadCachedDetails, input.loadCachedLists]);
  useEffect(() => {
    if (state.isLoading || state.error) return;
    let active = true;
    const timer = setTimeout(() => {
      void input.fetchList().catch((error: unknown) => {
        console.error('Console offline-first list refresh failed', error);
        if (active)
          setState((current) => ({
            ...current,
            isOffline: true,
            isStale: true,
            isLoading: false,
          }));
      });
    }, 50);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [input.fetchList, state.isLoading, state.error]);
  return { ...state, isRetryable: state.error?.retryable === true };
};
