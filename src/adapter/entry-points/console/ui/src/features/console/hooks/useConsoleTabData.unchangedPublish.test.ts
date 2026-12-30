import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import * as clientDiagnostics from '../lib/clientDiagnostics';
import { writeStoredConsoleLists } from '../lib/consoleDeviceStore';
import type { ConsoleStoredLists } from '../lib/consoleListSync';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

jest.mock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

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
    jest.restoreAllMocks();
  });

  it('keeps the visible state reference without JSON.stringify when a poll returns identical tab data', async () => {
    await writeStoredConsoleLists(storedLists(1));
    let now = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    let requestCount = 0;
    let releaseSecondPoll: (() => void) | undefined;
    global.fetch = jest.fn((url: string) => {
      if (url.includes('/lists/stream')) {
        return Promise.resolve({ ok: false, status: 404 });
      }
      if (!url.includes('/lists')) return new Promise(() => undefined);
      requestCount += 1;
      if (requestCount === 1) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            revision: 1,
            mode: 'full',
            tabs: {
              prs: {
                document: { statusOptions: [] },
                order: ['item-1'],
                upserts: [
                  {
                    id: 'item-1',
                    row: {
                      projectItemId: 'item-1',
                      itemId: 'item-1',
                      title: 'Same',
                    },
                  },
                ],
              },
            },
            removedTabs: [],
          }),
        });
      }
      return new Promise((resolve) => {
        releaseSecondPoll = () =>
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
      });
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());
    await waitFor(() => expect(result.current.lastRefreshedAt).toBe(1_000));
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    const visibleSnapshots = result.current.snapshots;

    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(releaseSecondPoll).toBeDefined());
    now = 2_000;
    jest
      .spyOn(clientDiagnostics, 'recordClientDiagnostic')
      .mockImplementation(() => undefined);
    const stringify = jest.spyOn(JSON, 'stringify');

    releaseSecondPoll?.();
    await waitFor(() => expect(result.current.lastRefreshedAt).toBe(2_000));
    await waitFor(() => expect(result.current.lastRefreshedAt).not.toBeNull());

    expect(stringify).not.toHaveBeenCalled();
    expect(result.current.snapshots).toBe(visibleSnapshots);
  });
});
