import 'fake-indexeddb/auto';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { writeStoredConsoleLists } from '../lib/consoleDeviceStore';
import type { ConsoleStoredLists } from '../lib/consoleListSync';
import {
  enableConsoleWebPush,
  resetConsoleWebPush,
} from '../lib/consoleWebPushState';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

jest.mock('../lib/consoleItemDetailPrefetch', () => ({
  ...jest.requireActual('../lib/consoleItemDetailPrefetch'),
  enqueueConsoleItemDetailPrefetch: jest.fn(),
}));

const prefetch = jest.requireMock('../lib/consoleItemDetailPrefetch') as {
  enqueueConsoleItemDetailPrefetch: jest.Mock;
};
const storyItem = (updatedAt: string) => ({
  projectItemId: 'story-item',
  itemId: 'story-item',
  url: 'https://github.com/acme/repo/issues/9',
  title: 'Story item',
  updatedAt,
});
const lists = (revision: number, updatedAt: string): ConsoleStoredLists => ({
  pjcode: 'acme',
  revision,
  tabs: {
    prs: {
      document: {
        stories: [
          {
            storyName: 'Story A',
            storyOptionId: 'story-a',
            color: 'BLUE',
            description: '',
            openItemCount: 1,
            storyViewUrl: null,
            items: [storyItem(updatedAt)],
          },
        ],
      },
      hasItems: false,
      order: [],
      rows: {},
    },
  },
});

describe('useConsoleTabData story item prefetch', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    prefetch.enqueueConsoleItemDetailPrefetch.mockClear();
    enableConsoleWebPush();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });
  afterEach(() => {
    cleanup();
    resetConsoleWebPush();
    delete (globalThis as Record<string, unknown>).__consoleRawFetchForTest;
  });

  it('prefetches a story row whose updatedAt changed in a newer revision', async () => {
    await writeStoredConsoleLists(lists(1, '2026-12-27T00:00:00Z'));
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            revision: 1,
            mode: 'delta',
            tabs: {},
            removedTabs: [],
          }),
          { status: 200 },
        ),
      ) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());
    await writeStoredConsoleLists(lists(2, '2026-12-28T00:00:00Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() =>
      expect(prefetch.enqueueConsoleItemDetailPrefetch).toHaveBeenCalled(),
    );
    const prefetchedItems =
      prefetch.enqueueConsoleItemDetailPrefetch.mock.calls.flatMap(
        ([payload]) => (payload as { items: Array<{ url: string }> }).items,
      );
    expect(prefetchedItems.map(({ url }) => url)).toContain(
      'https://github.com/acme/repo/issues/9',
    );
  });
});
