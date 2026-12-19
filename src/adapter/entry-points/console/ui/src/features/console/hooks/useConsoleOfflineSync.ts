import { useEffect } from 'react';
import type { ConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { fetchConsoleSyncPayload } from '../lib/consoleSyncClient';

export type ConsoleOfflineSyncOptions = { store: ConsoleOfflineStore | null; baseUrl: string; pjcode: string; fetchFn?: typeof fetch; intervalMs?: number };

export const useConsoleOfflineSync = ({ store, baseUrl, pjcode, fetchFn, intervalMs = 60_000 }: ConsoleOfflineSyncOptions): void => {
  useEffect(() => {
    if (store === null || typeof fetchFn !== 'function') return;
    let active = true;
    const refresh = async (): Promise<void> => {
      const result = await fetchConsoleSyncPayload({ baseUrl, pjcode, fetchFn });
      if (active && 'schemaVersion' in result) await store.replaceSync(result);
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), intervalMs);
    return () => { active = false; window.clearInterval(timer); };
  }, [baseUrl, fetchFn, intervalMs, pjcode, store]);
};
