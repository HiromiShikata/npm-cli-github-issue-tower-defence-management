import { renderHook, waitFor } from '@testing-library/react';
import { createConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { CONSOLE_TABS } from '../logic/types';
import { useConsoleTabData } from './useConsoleTabData';

describe('useConsoleTabData refresh time', () => {
  it('records the time of the last successful refresh and exposes it', async () => {
    const store = createConsoleOfflineStore(indexedDB);
    await store.replaceSync({
      schemaVersion: 1,
      pjcode: 'refreshed',
      syncedAt: '2026-06-19T00:00:00.000Z',
      revision: 1,
      sinceRevision: null,
      detailProjectItemIds: [],
      lists: Object.fromEntries(
        CONSOLE_TABS.map((tab) => [tab.name, { items: [] }]),
      ),
      details: [],
      completeness: { itemCount: 0, commentsCompleteCount: 0 },
    });

    const startedAt = Date.now();
    const { result } = renderHook(() => useConsoleTabData('refreshed', store));
    expect(result.current.lastRefreshedAt).toBeNull();

    await waitFor(() => expect(result.current.lastRefreshedAt).not.toBeNull());
    const refreshedAt = result.current.lastRefreshedAt ?? 0;
    expect(refreshedAt).toBeGreaterThanOrEqual(startedAt);
    expect(refreshedAt).toBeLessThanOrEqual(Date.now());
  });
});
