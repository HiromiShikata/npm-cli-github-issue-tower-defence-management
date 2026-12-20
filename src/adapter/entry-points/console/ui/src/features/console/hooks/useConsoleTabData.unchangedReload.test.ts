import { act, renderHook, waitFor } from '@testing-library/react';
import { createConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { useConsoleTabData } from './useConsoleTabData';

describe('useConsoleTabData device store updates', () => {
  it('keeps the stored snapshot visible while a sync is not replacing it', async () => {
    const store = createConsoleOfflineStore(indexedDB);
    await store.replaceSync({
      schemaVersion: 1,
      pjcode: 'acme',
      syncedAt: '2026-06-19T00:00:00.000Z',
      revision: 1,
      sinceRevision: null,
      detailProjectItemIds: [],
      lists: {
        prs: {
          items: [{ projectItemId: 'PVTI_1', relatedOpenPullRequestUrls: [] }],
        },
      },
      details: [],
      completeness: { itemCount: 1, commentsCompleteCount: 0 },
    });
    const { result } = renderHook(() => useConsoleTabData('acme', store));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const before = result.current.snapshots.prs;

    await act(async () => {
      await result.current.refreshSingleTab('prs');
    });

    expect(result.current.snapshots.prs).toEqual(before);
  });
});
