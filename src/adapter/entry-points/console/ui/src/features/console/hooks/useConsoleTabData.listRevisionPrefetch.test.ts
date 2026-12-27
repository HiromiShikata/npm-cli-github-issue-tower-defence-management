import 'fake-indexeddb/auto';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import {
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from '../lib/consoleDeviceStore';
import type { ConsoleStoredLists } from '../lib/consoleListSync';
import { handleConsolePush } from '../lib/consolePushSync';
import {
  enableConsoleWebPush,
  resetConsoleWebPush,
} from '../lib/consoleWebPushState';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

jest.mock('../lib/consoleItemDetailPrefetch', () => ({
  enqueueConsoleItemDetailPrefetch: jest.fn(
    (payload: { items?: Array<{ url: string }> }) => {
      const fetched = (
        jest.requireMock('../lib/consoleItemDetailPrefetch') as {
          fetched: string[];
        }
      ).fetched;
      for (const value of payload.items ?? []) {
        fetched.push(`detail:${value.url}`, `comments:${value.url}`);
      }
    },
  ),
  warmStoredConsoleItemDetails: jest.fn().mockResolvedValue(undefined),
  fetched: [] as string[],
}));

const prefetchModule = jest.requireMock('../lib/consoleItemDetailPrefetch') as {
  enqueueConsoleItemDetailPrefetch: jest.Mock;
  fetched: string[];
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

describe('useConsoleTabData list revision prefetch after push sync', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    resetConsoleWebPush();
    enableConsoleWebPush();
    prefetchModule.enqueueConsoleItemDetailPrefetch.mockClear();
    prefetchModule.fetched.length = 0;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  afterEach(() => {
    cleanup();
    jest.useRealTimers();
    resetConsoleWebPush();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it.each([{ changedIds: ['item-1'] }, { changedIds: ['item-1', 'item-2'] }])(
    'prefetches exactly the items changed in a pushed revision with no named network tabs ($changedIds)',
    async ({ changedIds }) => {
      const oldItems = [
        item('item-1', '2026-12-27T00:00:00Z'),
        item('item-2', '2026-12-27T00:00:00Z'),
        item('item-3', '2026-12-27T00:00:00Z'),
      ];
      await writeStoredConsoleLists(lists(10, oldItems));

      global.fetch = jest.fn(async (url: string) => {
        if (url === '/projects/acme/lists?since=10') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              revision: 10,
              mode: 'delta',
              tabs: {},
              removedTabs: [],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            revision: 11,
            mode: 'delta',
            tabs: {},
            removedTabs: [],
          }),
        };
      }) as unknown as typeof fetch;

      const { result } = renderHook(() => useConsoleTabData('acme'));
      await waitFor(() =>
        expect(result.current.snapshots.prs?.items).toHaveLength(3),
      );

      const pushedItems = oldItems.map((value) =>
        changedIds.includes(value.projectItemId)
          ? { ...value, updatedAt: '2026-12-27T00:01:00Z' }
          : value,
      );
      await handleConsolePush({
        indexedDb: indexedDB,
        fetch: jest.fn(
          async () =>
            new Response(
              JSON.stringify({
                revision: 11,
                mode: 'delta',
                tabs: {
                  prs: {
                    upserts: changedIds.map((id) => ({
                      id,
                      row: pushedItems.find(
                        (value) => value.projectItemId === id,
                      ),
                    })),
                  },
                },
                removedTabs: [],
              }),
              { status: 200 },
            ),
        ),
        showNotification: jest.fn(async () => undefined),
      });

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
      expect(prefetchModule.fetched).toEqual(
        changedIds.flatMap((id) => [
          `detail:https://github.com/acme/repo/issues/${id}`,
          `comments:https://github.com/acme/repo/issues/${id}`,
        ]),
      );
      expect(
        prefetchModule.enqueueConsoleItemDetailPrefetch,
      ).toHaveBeenCalledWith(expect.anything(), 'prs');
      await expect(readStoredConsoleLists('acme')).resolves.toEqual(
        expect.objectContaining({ revision: 11 }),
      );
    },
  );
});
