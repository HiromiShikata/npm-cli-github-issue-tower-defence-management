import { useEffect } from 'react';
import type { ConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { fetchConsoleSyncPayload } from '../lib/consoleSyncClient';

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
    const refresh = async (): Promise<void> => {
      const meta =
        typeof store.readSyncMeta === 'function'
          ? await store.readSyncMeta(pjcode)
          : null;
      const result = await fetchConsoleSyncPayload({
        baseUrl,
        pjcode,
        fetchFn: resolvedFetchFn,
        sinceRevision: meta?.revision ?? null,
        knownSyncTag: meta?.syncTag ?? null,
      });
      if ('kind' in result && result.kind === 'unchanged') return;
      if ('kind' in result && result.kind !== 'network') {
        console.warn(
          `The console sync for ${pjcode} was not stored: ${JSON.stringify(result)}`,
        );
        return;
      }
      if (active && 'schemaVersion' in result) await store.replaceSync(result);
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
