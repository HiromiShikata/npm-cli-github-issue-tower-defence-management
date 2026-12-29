import 'fake-indexeddb/auto';
import { renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { writeStoredConsoleLists } from '../lib/consoleDeviceStore';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import type { ConsoleStoredLists } from '../lib/consoleListSync';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

type Item = {
  projectItemId: string;
  itemId: string;
  url: string;
  title: string;
};

const item = (id: string): Item => ({
  projectItemId: id,
  itemId: id,
  url: `https://github.com/acme/repo/issues/${id}`,
  title: id,
});

const awaitingOwnerLists = (
  items: Item[],
  revision: number,
): ConsoleStoredLists =>
  ({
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
  }) as unknown as ConsoleStoredLists;

describe('useConsoleTabData reopen with a cached revision equal to the server revision', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    jest.restoreAllMocks();
  });

  it('prefers the awaiting-owner item URLs when the reopened lists are unchanged', async () => {
    const items = [item('item-1'), item('item-2')];
    await writeStoredConsoleLists(awaitingOwnerLists(items, 11));
    const setPreferredItemUrls = jest.spyOn(
      sharedConsoleImagePrefetcher,
      'setPreferredItemUrls',
    );
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        revision: 11,
        mode: 'delta',
        tabs: {},
        removedTabs: [],
      }),
    })) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => expect(result.current.lastRefreshedAt).not.toBeNull());
    expect(setPreferredItemUrls).toHaveBeenLastCalledWith(
      items.map((value) => value.url),
    );
  });
});
