import 'fake-indexeddb/auto';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

const response = (revision: number, includeQueued = true) => ({
  revision,
  mode: 'full',
  removedTabs: [],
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
            title: `Title ${revision}`,
          },
        },
      ],
    },
    ...(includeQueued
      ? {
          queued: {
            document: { statusOptions: [] },
            order: [],
            upserts: [],
          },
        }
      : {}),
  },
});

describe('useConsoleTabData refreshSingleTab', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    cleanup();
  });

  it('returns the snapshot applied to the refreshed tab', async () => {
    let revision = 1;
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/lists/stream')) return { ok: false, status: 404 };
      return { ok: true, status: 200, json: async () => response(revision++) };
    }) as unknown as typeof fetch;
    const hook = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(hook.result.current.snapshots.prs).not.toBeNull(),
    );

    const refreshed = await hook.result.current.refreshSingleTab('prs');

    expect(refreshed).toBe(hook.result.current.snapshots.prs);
    expect(refreshed?.items[0]?.title).toBe('Title 2');
  });

  it('returns null when the refreshed response has no requested tab', async () => {
    let first = true;
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/lists/stream')) return { ok: false, status: 404 };
      const body = response(first ? 1 : 2, first);
      first = false;
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;
    const hook = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(hook.result.current.snapshots.prs).not.toBeNull(),
    );

    await expect(
      hook.result.current.refreshSingleTab('queued'),
    ).resolves.toBeNull();
  });
});
