import 'fake-indexeddb/auto';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { recordClientDiagnostic } from '../lib/clientDiagnostics';
import {
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from '../lib/consoleDeviceStore';
import type { ConsoleStoredLists } from '../lib/consoleListSync';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

jest.mock('../lib/clientDiagnostics', () => ({
  ...jest.requireActual('../lib/clientDiagnostics'),
  recordClientDiagnostic: jest.fn(),
}));

jest.mock('../lib/consoleDeviceStore', () => {
  const actual = jest.requireActual('../lib/consoleDeviceStore');
  return {
    ...actual,
    readStoredConsoleLists: jest.fn(actual.readStoredConsoleLists),
  };
});

const actualReadStoredConsoleLists = jest.requireActual(
  '../lib/consoleDeviceStore',
).readStoredConsoleLists as typeof readStoredConsoleLists;

const readMock = readStoredConsoleLists as jest.MockedFunction<
  typeof readStoredConsoleLists
>;
const recordMock = recordClientDiagnostic as jest.MockedFunction<
  typeof recordClientDiagnostic
>;

const deviceCopy = (revision: number, title: string): ConsoleStoredLists => ({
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

const fullPrsResponse = (revision: number, title: string) => ({
  revision,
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

const answerWith = (body: unknown) =>
  jest.fn(async () => ({ ok: true, status: 200, json: async () => body }));

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

type RecordedDraft = {
  type: string;
  phase?: unknown;
  elapsedMs?: unknown;
  storedRevisionPresent?: unknown;
  activeTab?: unknown;
};

const recordedDrafts = (): RecordedDraft[] =>
  recordMock.mock.calls.map(
    ([draft]) => draft as unknown as RecordedDraft,
  );

const hydrationPhases = (): string[] =>
  recordedDrafts()
    .filter((draft) => draft.type === 'list_hydration_progress')
    .map((draft) => String(draft.phase));

describe('useConsoleTabData list hydration runs beside the server request', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
    readMock.mockImplementation(actualReadStoredConsoleLists);
    recordMock.mockClear();
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    cleanup();
  });

  it('asks the server for the lists while the device read has not settled, and paints the server result', async () => {
    readMock.mockImplementation(() => never());
    const fetchMock = answerWith(fullPrsResponse(11, 'network title'));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'network title',
      ),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/projects/acme/lists'),
      expect.anything(),
    );
    expect(result.current.isLoading).toBe(false);
  });

  it('paints the device copy as soon as the device read resolves, while the server request is still pending', async () => {
    await writeStoredConsoleLists(deviceCopy(10, 'Cached title'));
    global.fetch = jest.fn(() => never()) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());
    expect(result.current.snapshots.prs?.fromCache).toBe(true);
    expect(result.current.snapshots.prs?.items[0]?.title).toBe('Cached title');
    expect(result.current.isLoading).toBe(false);
  });

  it('does not let a device read that finishes after a newer server result overwrite it', async () => {
    let releaseDeviceRead: (value: ConsoleStoredLists | null) => void =
      () => undefined;
    readMock.mockImplementation(
      () =>
        new Promise<ConsoleStoredLists | null>((resolve) => {
          releaseDeviceRead = resolve;
        }),
    );
    global.fetch = answerWith(
      fullPrsResponse(11, 'network title'),
    ) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'network title',
      ),
    );
    await act(async () => {
      releaseDeviceRead(deviceCopy(10, 'Older device title'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.snapshots.prs?.items[0]?.title).toBe(
      'network title',
    );
    expect(result.current.snapshots.prs?.fromCache).toBe(false);
  });

  it('settles to the error state, not loading, when the device has no copy and the server request fails', async () => {
    global.fetch = jest.fn(async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.isLoading).toBe(false);
    expect(result.current.snapshots.prs).toBeNull();
  });

  it('keeps the stored list in the device when a server request fails', async () => {
    await writeStoredConsoleLists(deviceCopy(10, 'Cached title'));
    global.fetch = jest.fn(async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    const stored = await actualReadStoredConsoleLists('acme');
    expect(stored?.revision).toBe(10);
    expect(result.current.snapshots.prs?.items[0]?.title).toBe('Cached title');
  });

  it('reports each hydration phase and the publish as client diagnostics', async () => {
    await writeStoredConsoleLists(deviceCopy(10, 'Cached title'));
    global.fetch = jest.fn(() => never()) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());
    expect(hydrationPhases()).toEqual(
      expect.arrayContaining([
        'open_started',
        'open_succeeded',
        'get_succeeded',
        'transaction_completed',
        'published',
      ]),
    );
    const getEvent = recordedDrafts().find(
      (draft) => draft.phase === 'get_succeeded',
    );
    expect(getEvent).toMatchObject({
      type: 'list_hydration_progress',
      storedRevisionPresent: true,
      activeTab: expect.any(String),
    });
    expect(typeof getEvent?.elapsedMs).toBe('number');
  });

  it('reports a miss when the device has no copy', async () => {
    global.fetch = jest.fn(() => never()) as unknown as typeof fetch;

    renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => expect(hydrationPhases()).toContain('miss'));
    const missEvent = recordedDrafts().find(
      (draft) => draft.phase === 'miss',
    );
    expect(missEvent).toMatchObject({ storedRevisionPresent: false });
  });
});
