import 'fake-indexeddb/auto';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import {
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from '../lib/consoleDeviceStore';
import type { ConsoleStoredLists } from '../lib/consoleListSync';
import { startConsoleStoredListsPreload } from '../lib/consoleStoredListsPreload';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

jest.mock('../lib/consoleDeviceStore', () => {
  const actual = jest.requireActual('../lib/consoleDeviceStore');
  return {
    ...actual,
    readStoredConsoleLists: jest.fn(actual.readStoredConsoleLists),
  };
});

jest.mock('../lib/clientDiagnostics', () => ({
  ...jest.requireActual('../lib/clientDiagnostics'),
  recordClientDiagnostic: jest.fn(),
}));

const actualReadStoredConsoleLists = jest.requireActual(
  '../lib/consoleDeviceStore',
).readStoredConsoleLists as typeof readStoredConsoleLists;

const readMock = readStoredConsoleLists as jest.MockedFunction<
  typeof readStoredConsoleLists
>;

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

const storedLists = (title: string): ConsoleStoredLists => ({
  pjcode: 'acme',
  revision: 10,
  tabs: {
    prs: {
      document: { statusOptions: [] },
      hasItems: true,
      order: ['item-1'],
      rows: { 'item-1': { projectItemId: 'item-1', title, itemId: 'item-1' } },
    },
  },
});

const networkLists = (title: string) => ({
  revision: 11,
  mode: 'full',
  tabs: {
    prs: {
      document: { statusOptions: [] },
      order: ['item-1'],
      upserts: [
        {
          id: 'item-1',
          row: { projectItemId: 'item-1', title, itemId: 'item-1' },
        },
      ],
    },
  },
  removedTabs: [],
});

describe('useConsoleTabData preloaded saved lists', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
    readMock.mockReset();
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    cleanup();
    jest.restoreAllMocks();
  });

  it('publishes the saved lists started by the page preload without a second device read', async () => {
    await writeStoredConsoleLists(storedLists('preloaded title'));
    readMock.mockImplementation(actualReadStoredConsoleLists);
    startConsoleStoredListsPreload('/projects/acme/prs');
    readMock.mockImplementation(never);
    global.fetch = jest.fn(() => never()) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'preloaded title',
      ),
    );
    expect(result.current.snapshots.prs?.fromCache).toBe(true);
    expect(readMock).toHaveBeenCalledTimes(1);
    expect(readMock).toHaveBeenCalledWith('acme', expect.any(Function));
  });

  it('reads saved lists directly when no preload exists', async () => {
    await writeStoredConsoleLists(storedLists('direct title'));
    readMock.mockImplementation(actualReadStoredConsoleLists);
    global.fetch = jest.fn(() => never()) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'direct title',
      ),
    );
    expect(result.current.snapshots.prs?.fromCache).toBe(true);
    expect(readMock).toHaveBeenCalledWith('acme', expect.any(Function));
  });

  it('logs a rejected preload and continues with the list request without cached lists', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {
      return undefined;
    });
    readMock.mockRejectedValue(new Error('preload failed'));
    startConsoleStoredListsPreload('/projects/acme/prs');
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => networkLists('network title'),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'network title',
      ),
    );
    expect(consoleError).toHaveBeenCalledWith(
      'Failed to read the device copy of the lists',
      expect.any(Error),
    );
    expect(result.current.snapshots.prs?.fromCache).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/projects/acme/lists'),
      expect.anything(),
    );
  });
});
