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
  prefetchUpdatedItems,
  useConsoleTabData,
} from './useConsoleTabData';

jest.mock('../lib/consoleItemDetailPrefetch', () => ({
  ...jest.requireActual('../lib/consoleItemDetailPrefetch'),
  enqueueConsoleItemDetailPrefetch: jest.fn(),
  warmStoredConsoleItemDetails: jest.fn().mockResolvedValue(undefined),
}));

const prefetchModule = jest.requireMock('../lib/consoleItemDetailPrefetch') as {
  enqueueConsoleItemDetailPrefetch: jest.Mock;
};

type Item = {
  projectItemId: string;
  itemId: string;
  url: string;
  title: string;
  updatedAt: string;
};

const item = (id: string, updatedAt: string): Item => ({
  projectItemId: id,
  itemId: id,
  url: `https://github.com/acme/repo/issues/${id}`,
  title: id,
  updatedAt,
});

const lists = (revision: number, items: Item[]): ConsoleStoredLists => ({
  pjcode: 'acme',
  revision,
  tabs: {
    prs: {
      document: { statusOptions: [] },
      hasItems: true,
      order: items.map(({ projectItemId }) => projectItemId),
      rows: Object.fromEntries(
        items.map((value) => [value.projectItemId, value]),
      ),
    },
  },
});

describe('useConsoleTabData list revision prefetch after store sync', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    resetConsoleWebPush();
    enableConsoleWebPush();
    prefetchModule.enqueueConsoleItemDetailPrefetch.mockClear();
    Object.defineProperty(globalThis, '__consoleRawFetchForTest', {
      configurable: true,
      value: true,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  afterEach(() => {
    cleanup();
    jest.useRealTimers();
    resetConsoleWebPush();
    Reflect.deleteProperty(globalThis, '__consoleRawFetchForTest');
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it.each([{ changedIds: ['item-1'] }, { changedIds: ['item-1', 'item-2'] }])(
    'prefetches exactly the items changed in a newer stored revision ($changedIds)',
    async ({ changedIds }) => {
      const oldItems = [
        item('item-1', '2026-12-27T00:00:00Z'),
        item('item-2', '2026-12-27T00:00:00Z'),
        item('item-3', '2026-12-27T00:00:00Z'),
      ];
      await writeStoredConsoleLists(lists(10, oldItems));

      global.fetch = jest.fn(
        async () =>
          new Response(
            JSON.stringify({
              revision: 10,
              mode: 'delta',
              tabs: {},
              removedTabs: [],
            }),
            { status: 200 },
          ),
      ) as unknown as typeof fetch;

      const { result } = renderHook(() => useConsoleTabData('acme'));
      await waitFor(() => {
        expect(result.current.snapshots.prs?.items).toHaveLength(3);
        expect(result.current.isAllTabsSettled).toBe(true);
      });
      prefetchModule.enqueueConsoleItemDetailPrefetch.mockClear();

      const pushedItems = oldItems.map((value) =>
        changedIds.includes(value.projectItemId)
          ? { ...value, updatedAt: '2026-12-27T00:01:00Z' }
          : value,
      );
      await writeStoredConsoleLists(lists(11, pushedItems));

      document.dispatchEvent(new Event('visibilitychange'));

      await waitFor(() =>
        expect(
          prefetchModule.enqueueConsoleItemDetailPrefetch,
        ).toHaveBeenCalledTimes(1),
      );
      const [payload] = prefetchModule.enqueueConsoleItemDetailPrefetch.mock
        .calls[0] as [{ items: Item[] }, string];
      expect(payload.items.map(({ projectItemId }) => projectItemId)).toEqual(
        changedIds,
      );
      expect(
        prefetchModule.enqueueConsoleItemDetailPrefetch,
      ).toHaveBeenCalledWith(expect.anything(), 'prs');
    },
  );
});

describe('prefetchUpdatedItems on a page with no earlier snapshot of the tab', () => {
  beforeEach(() => {
    prefetchModule.enqueueConsoleItemDetailPrefetch.mockClear();
  });

  // A reload starts with no in-memory snapshot. The stored lists already match
  // the server then, so no item changed and none may be prefetched: the device
  // copy's media was stored when the item was first seen.
  it.each([
    { name: 'no snapshot map', previousSnapshots: undefined },
    { name: 'a null snapshot for the tab', previousSnapshots: { prs: null } },
  ])('prefetches nothing when the tab has $name', ({ previousSnapshots }) => {
    const items = Array.from({ length: 400 }, (_, index) =>
      item(`item-${index}`, '2026-12-27T00:00:00Z'),
    );

    prefetchUpdatedItems(
      lists(10, items),
      previousSnapshots as unknown as Parameters<
        typeof prefetchUpdatedItems
      >[1],
    );

    expect(
      prefetchModule.enqueueConsoleItemDetailPrefetch,
    ).not.toHaveBeenCalled();
  });
});
