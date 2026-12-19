import { useEffect } from 'react';
import type { ConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { fetchConsoleSyncPayload } from '../lib/consoleSyncClient';

const SYNC_IN_FLIGHT_LIMIT_MS = 30_000;

export type ConsoleOfflineSyncOptions = {
  store: ConsoleOfflineStore | null;
  baseUrl: string;
  pjcode: string;
  fetchFn?: typeof fetch;
  intervalMs?: number;
};

export const useConsoleOfflineSync = ({
  store,
  baseUrl,
  pjcode,
  fetchFn,
  intervalMs = 60_000,
}: ConsoleOfflineSyncOptions): void => {
  useEffect(() => {
    const resolvedFetchFn = fetchFn ?? globalThis.fetch;
    if (store === null || typeof resolvedFetchFn !== 'function') return;
    let active = true;
    const unsubscribe =
      typeof store.subscribe === 'function'
        ? store.subscribe(() => undefined)
        : undefined;
    let inFlightSince: number | null = null;
    const refresh = async (): Promise<void> => {
      const startedAt = Date.now();
      if (
        inFlightSince !== null &&
        startedAt - inFlightSince < SYNC_IN_FLIGHT_LIMIT_MS
      )
        return;
      inFlightSince = startedAt;
      try {
        const result = await fetchConsoleSyncPayload({
          baseUrl,
          pjcode,
          fetchFn: resolvedFetchFn,
        });
        if (active && 'schemaVersion' in result)
          await store.replaceSync(result);
      } finally {
        if (inFlightSince === startedAt) inFlightSince = null;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), intervalMs);
    return () => {
      active = false;
      window.clearInterval(timer);
      unsubscribe?.();
    };
  }, [baseUrl, fetchFn, intervalMs, pjcode, store]);
};
