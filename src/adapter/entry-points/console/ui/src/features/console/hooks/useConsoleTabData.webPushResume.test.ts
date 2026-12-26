import 'fake-indexeddb/auto';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { writeStoredConsoleLists } from '../lib/consoleDeviceStore';
import type { ConsoleStoredLists } from '../lib/consoleListSync';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

jest.mock(
  '../lib/consoleWebPushState',
  () => ({ isConsoleWebPushEnabled: jest.fn(() => true) }),
  { virtual: true },
);

const storedLists = (revision: number, title: string): ConsoleStoredLists => ({
  pjcode: 'acme',
  revision,
  tabs: {
    prs: {
      document: { statusOptions: [] },
      hasItems: true,
      order: ['item-1'],
      rows: { 'item-1': { projectItemId: 'item-1', title, itemId: 'item-1' } },
    },
  },
});

describe('useConsoleTabData resumed web push state', () => {
  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    global.fetch = jest.fn(
      () => new Promise<never>(() => undefined),
    ) as unknown as typeof fetch;
    await writeStoredConsoleLists(storedLists(10, 'old title'));
  });

  afterEach(() => {
    cleanup();
  });

  it('reads a newer stored list when a suspended page becomes visible before the network answers', async () => {
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe('old title'),
    );

    await writeStoredConsoleLists(storedLists(11, 'new title'));
    document.dispatchEvent(new Event('visibilitychange'));

    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe('new title'),
    );
    expect(global.fetch).toHaveBeenCalled();
  });
});
