import 'fake-indexeddb/auto';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { enqueueConsoleItemDetailPrefetch } from '../lib/consoleItemDetailPrefetch';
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

jest.mock('../lib/consoleItemDetailPrefetch', () => {
  const actual = jest.requireActual('../lib/consoleItemDetailPrefetch');
  return {
    ...actual,
    enqueueConsoleItemDetailPrefetch: jest.fn(),
  };
});

const storedLists = (revision: number, title: string): ConsoleStoredLists => ({
  pjcode: 'acme',
  revision,
  tabs: {
    prs: {
      document: { statusOptions: [] },
      hasItems: true,
      order: ['item-1'],
      rows: {
        'item-1': {
          projectItemId: 'item-1',
          title,
          itemId: 'item-1',
          updatedAt: `2026-12-27T00:00:0${revision % 10}Z`,
        },
      },
    },
  },
});

describe('useConsoleTabData detail prefetch for lists advanced outside the page', () => {
  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    jest.clearAllMocks();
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

  it('enqueues the detail prefetch for the items of a newer stored list read on becoming visible', async () => {
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe('old title'),
    );

    await writeStoredConsoleLists(storedLists(11, 'new title'));
    document.dispatchEvent(new Event('visibilitychange'));

    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe('new title'),
    );
    const enqueued = (
      enqueueConsoleItemDetailPrefetch as unknown as jest.Mock
    ).mock.calls.map(([payload, tab]) => ({
      tab,
      titles: (payload as { items: { title: string }[] }).items.map(
        (item) => item.title,
      ),
    }));
    expect(enqueued).toContainEqual({ tab: 'prs', titles: ['new title'] });
  });
});
