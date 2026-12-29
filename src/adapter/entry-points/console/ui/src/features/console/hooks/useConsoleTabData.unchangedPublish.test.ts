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

const listsResponse = (revision: number, title: string) => ({
  revision,
  mode: 'full',
  tabs: {
    prs: {
      document: { statusOptions: [] },
      order: ['item-1'],
      upserts: [
        {
          id: 'item-1',
          row: { projectItemId: 'item-1', itemId: 'item-1', title },
        },
      ],
    },
  },
  removedTabs: [],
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

    const tabData = new Set<unknown>([
      visibleSnapshots,
      visibleSnapshots.prs,
      visibleSnapshots.prs?.items,
    ]);
    const tabDataStringifyCalls = stringify.mock.calls.filter(([value]) =>
      tabData.has(value),
    );
    expect(tabDataStringifyCalls).toHaveLength(0);
    expect(result.current.snapshots).toBe(visibleSnapshots);
  });

  it('exposes changed snapshots for the shown and another loaded board', async () => {
    let alphaRevision = 1;
    global.fetch = jest.fn(async (url: string) => {
      if (!url.includes('/lists')) {
        return { ok: true, status: 200, json: async () => ({}) } as Response;
      }
      const isAlpha = url.includes('/projects/alpha/');
      const title = isAlpha
        ? alphaRevision === 1
          ? 'Alpha initial item'
          : 'Alpha refreshed item'
        : 'Beta initial item';
      return {
        ok: true,
        status: 200,
        json: async () => listsResponse(isAlpha ? alphaRevision : 1, title),
      } as Response;
    }) as unknown as typeof fetch;

    const { result, rerender } = renderHook(
      ({ pjcode }: { pjcode: string }) => useConsoleTabData(pjcode),
      { initialProps: { pjcode: 'alpha' } },
    );
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'Alpha initial item',
      ),
    );

    alphaRevision = 2;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'Alpha refreshed item',
      ),
    );

    rerender({ pjcode: 'beta' });
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'Beta initial item',
      ),
    );
    expect(result.current.snapshotsByProject.alpha.prs?.items[0]?.title).toBe(
      'Alpha refreshed item',
    );
    expect(result.current.snapshotsByProject.beta.prs?.items[0]?.title).toBe(
      'Beta initial item',
    );
  });

  it('keeps snapshotsByProject identity when data does not change', async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (!url.includes('/lists')) {
        return { ok: true, status: 200, json: async () => ({}) } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => listsResponse(1, 'Stable item'),
      } as Response;
    }) as unknown as typeof fetch;

    const { result, rerender } = renderHook(() => useConsoleTabData('alpha'));
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe('Stable item'),
    );
    const snapshotsByProject = result.current.snapshotsByProject;

    rerender();

    expect(result.current.snapshotsByProject).toBe(snapshotsByProject);
  });
});
