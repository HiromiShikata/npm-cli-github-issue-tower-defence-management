import 'fake-indexeddb/auto';
import { renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { writeStoredConsoleLists } from '../lib/consoleDeviceStore';
import type { ConsoleStoredLists } from '../lib/consoleListSync';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

const storedLists = (revision: number): ConsoleStoredLists => ({
  pjcode: 'acme',
  revision,
  tabs: {
    prs: {
      document: { statusOptions: [] },
      hasItems: true,
      order: ['item-1'],
      rows: {
        'item-1': { projectItemId: 'item-1', itemId: 'item-1', title: 'Same' },
      },
    },
  },
});

describe('useConsoleTabData unchanged tab publishing', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
  });

  it('keeps the visible state reference without JSON.stringify when a poll returns identical tab data', async () => {
    await writeStoredConsoleLists(storedLists(1));
    let releaseServer: (() => void) | undefined;
    global.fetch = jest.fn(
      () =>
        new Promise((resolve) => {
          releaseServer = () =>
            resolve({
              ok: true,
              status: 200,
              json: async () => ({
                revision: 1,
                mode: 'delta',
                tabs: {},
                removedTabs: [],
              }),
            });
        }),
    ) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    const visibleSnapshots = result.current.snapshots;
    const stringify = jest.spyOn(JSON, 'stringify');

    releaseServer?.();
    await waitFor(() => expect(result.current.lastRefreshedAt).not.toBeNull());

    expect(stringify).not.toHaveBeenCalled();
    expect(result.current.snapshots).toBe(visibleSnapshots);
  });
});
