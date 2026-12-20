import { act, renderHook, waitFor } from '@testing-library/react';
import { createConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { CONSOLE_TABS } from '../logic/types';
import {
  isConsoleActiveTabLoading,
  useConsoleTabData,
} from './useConsoleTabData';

describe('useConsoleTabData', () => {
  it('identifies an unsettled empty tab as loading', () => {
    expect(isConsoleActiveTabLoading(false, null)).toBe(true);
    expect(isConsoleActiveTabLoading(true, null)).toBe(false);
  });

  it('reads every tab from the supplied device store', async () => {
    const store = createConsoleOfflineStore(indexedDB);
    await store.replaceSync({
      schemaVersion: 1,
      pjcode: 'acme',
      syncedAt: '2026-06-19T00:00:00.000Z',
      revision: 1,
      sinceRevision: null,
      detailProjectItemIds: [],
      lists: Object.fromEntries(
        CONSOLE_TABS.map((tab) => [
          tab.name,
          {
            items:
              tab.name === 'prs'
                ? [
                    {
                      number: 1,
                      projectItemId: 'PVTI_1',
                      relatedOpenPullRequestUrls: [9],
                    },
                  ]
                : [],
          },
        ]),
      ),
      details: [],
      completeness: { itemCount: 0, commentsCompleteCount: 0 },
    });

    const { result } = renderHook(() => useConsoleTabData('acme', store));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.snapshots.prs?.items).toEqual([
      expect.objectContaining({
        projectItemId: 'PVTI_1',
        relatedOpenPullRequestUrls: [],
      }),
    ]);
    expect(result.current.snapshots.prs?.generatedAt).toBe(
      '2026-06-19T00:00:00.000Z',
    );
    expect(result.current.isAllTabsSettled).toBe(true);
  });

  it('refreshes snapshots immediately after the store receives a sync', async () => {
    const store = createConsoleOfflineStore(indexedDB);
    const { result } = renderHook(() => useConsoleTabData('acme', store));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await store.replaceSync({
        schemaVersion: 1,
        pjcode: 'acme',
        syncedAt: '2026-06-19T01:00:00.000Z',
        revision: 2,
        sinceRevision: 1,
        detailProjectItemIds: [],
        lists: {
          prs: {
            items: [
              { projectItemId: 'PVTI_2', relatedOpenPullRequestUrls: [] },
            ],
          },
        },
        details: [],
        completeness: { itemCount: 1, commentsCompleteCount: 0 },
      });
    });

    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.projectItemId).toBe(
        'PVTI_2',
      ),
    );
  });
});
