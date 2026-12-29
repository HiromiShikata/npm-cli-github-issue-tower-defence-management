import 'fake-indexeddb/auto';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import type {
  ConsoleListsResponse,
  ConsoleStoredLists,
} from '../lib/consoleListSync';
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

jest.mock('../lib/clientDiagnostics', () => ({
  ...jest.requireActual('../lib/clientDiagnostics'),
  recordClientDiagnostic: jest.fn(),
}));

jest.mock('../lib/consoleImagePrefetch', () => {
  const actual = jest.requireActual('../lib/consoleImagePrefetch');
  return {
    ...actual,
    sharedConsoleImagePrefetcher: {
      ...actual.sharedConsoleImagePrefetcher,
      setPreferredItemUrls: jest.fn(),
    },
  };
});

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

const awaitingOwnerLists = (items: Item[]): ConsoleStoredLists =>
  ({
    pjcode: 'acme',
    revision: 11,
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
  }) as unknown as ConsoleStoredLists;

const setPreferredItemUrls =
  sharedConsoleImagePrefetcher.setPreferredItemUrls as unknown as jest.Mock;

describe('prefetchUpdatedItems marks images to fetch first', () => {
  beforeEach(() => {
    setPreferredItemUrls.mockClear();
  });

  it('prefers the awaiting-owner items when the tab has no earlier snapshot', () => {
    const items = [
      item('item-1', '2026-12-29T00:00:00Z'),
      item('item-2', '2026-12-29T00:00:00Z'),
    ];

    prefetchUpdatedItems(awaitingOwnerLists(items), undefined);

    expect(setPreferredItemUrls).toHaveBeenLastCalledWith(
      items.map((value) => value.url),
    );
  });

  it('prefers the updated items together with the awaiting-owner items', () => {
    const previousItem = item('item-1', '2026-12-28T00:00:00Z');
    const items = [
      item('item-1', '2026-12-29T00:00:00Z'),
      item('item-2', '2026-12-28T00:00:00Z'),
    ];
    const previousSnapshots = {
      prs: { items: [previousItem, items[1]], stories: [] },
    } as unknown as Parameters<typeof prefetchUpdatedItems>[1];

    prefetchUpdatedItems(awaitingOwnerLists(items), previousSnapshots);

    expect(setPreferredItemUrls).toHaveBeenLastCalledWith(
      expect.arrayContaining([items[0].url, items[1].url]),
    );
    expect(setPreferredItemUrls.mock.calls.at(-1)?.[0]).toHaveLength(2);
  });
});

const listsResponse = (
  revision: number,
  items: Item[],
): ConsoleListsResponse => ({
  revision,
  mode: 'full',
  removedTabs: [],
  tabs: {
    prs: {
      document: { statusOptions: [] },
      order: items.map(({ projectItemId }) => projectItemId),
      upserts: items.map((value) => ({ id: value.projectItemId, row: value })),
    },
  },
});

describe('useConsoleTabData sets the preferred images when a server refresh changes tabs', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    setPreferredItemUrls.mockClear();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    cleanup();
  });

  it('prefers the awaiting-owner item URLs on the first full load with changed tabs', async () => {
    const items = [
      item('item-1', '2026-12-29T00:00:00Z'),
      item('item-2', '2026-12-29T00:00:00Z'),
    ];
    const response = listsResponse(11, items);
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => response,
    })) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => {
      expect(result.current.snapshots.prs?.items).toHaveLength(2);
      expect(setPreferredItemUrls).toHaveBeenLastCalledWith(
        items.map((value) => value.url),
      );
    });
  });
});
