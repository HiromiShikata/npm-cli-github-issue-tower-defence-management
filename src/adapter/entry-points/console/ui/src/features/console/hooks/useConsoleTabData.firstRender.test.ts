import 'fake-indexeddb/auto';
import { cleanup, renderHook } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import {
  forgetStoredConsoleListsMemory,
  rememberStoredConsoleLists,
} from '../lib/consoleStoredListsMemory';
import { useConsoleTabData } from './useConsoleTabData';

describe('useConsoleTabData first render', () => {
  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    cleanup();
    forgetStoredConsoleListsMemory();
  });

  it('shows stored lists already loaded in memory on the first render', () => {
    globalThis.indexedDB = new IDBFactory();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
    global.fetch = jest.fn(
      () => new Promise<never>(() => undefined),
    ) as unknown as typeof fetch;
    rememberStoredConsoleLists({
      pjcode: 'acme',
      revision: 10,
      tabs: {
        prs: {
          document: { statusOptions: [] },
          hasItems: true,
          order: ['item-1'],
          rows: {
            'item-1': {
              projectItemId: 'item-1',
              title: 'Cached title',
              itemId: 'item-1',
            },
          },
        },
      },
    });

    const { result } = renderHook(() => useConsoleTabData('acme'));

    expect(result.current.snapshots.prs?.items[0]?.title).toBe('Cached title');
    expect(result.current.snapshots.prs?.fromCache).toBe(true);
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
  });
});
