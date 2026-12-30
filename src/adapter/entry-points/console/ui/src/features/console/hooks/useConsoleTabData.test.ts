import 'fake-indexeddb/auto';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import {
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from '../lib/consoleDeviceStore';
import {
  buildConsoleTabPayload,
  type ConsoleStoredLists,
} from '../lib/consoleListSync';
import { sharedConsoleRequestPriorityGate } from '../lib/consoleRequestPriorityGate';
import {
  CONSOLE_TAB_REFRESH_INTERVAL_MS,
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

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

type FetchCall = { url: string; resolve?: () => void };

const serveLists = (calls: FetchCall[], responder: (url: string) => unknown) =>
  jest.fn(async (url: string) => {
    if (url.includes('/lists/stream')) return { ok: false, status: 404 };
    calls.push({ url });
    const body = responder(url);
    return { ok: true, status: 200, json: async () => body };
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

describe('useConsoleTabData device copy and delta sync', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    cleanup();
  });

  it('refreshes the lists again 45 seconds after the previous refresh', async () => {
    jest.useFakeTimers();
    const calls: FetchCall[] = [];
    global.fetch = serveLists(calls, () =>
      fullPrsResponse(11, 'Updated'),
    ) as unknown as typeof fetch;

    const { result, unmount } = renderHook(() => useConsoleTabData('acme'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(0);
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const initialListCallCount = calls.filter(({ url }) =>
      url.includes('/lists'),
    ).length;

    await act(async () => {
      await jest.advanceTimersByTimeAsync(44_000);
    });
    expect(calls.filter(({ url }) => url.includes('/lists'))).toHaveLength(
      initialListCallCount,
    );

    await act(async () => {
      await jest.advanceTimersByTimeAsync(1_000);
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(CONSOLE_TAB_REFRESH_INTERVAL_MS).toBe(45_000);
    expect(
      calls.filter(({ url }) => url.includes('/lists')).length,
    ).toBeGreaterThan(initialListCallCount);
    unmount();
    jest.useRealTimers();
  });

  it('renders the device copy before the network answers', async () => {
    await writeStoredConsoleLists(deviceCopy(10, 'Cached title'));
    global.fetch = jest.fn(
      () => new Promise<never>(() => undefined),
    ) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());
    expect(result.current.snapshots.prs?.fromCache).toBe(true);
    expect(result.current.snapshots.prs?.items[0]?.title).toBe('Cached title');
    expect(result.current.isLoading).toBe(false);
  });

  it('shows the device copy of the project switched to, and a sync of the previous project does not empty it', async () => {
    await writeStoredConsoleLists({
      ...deviceCopy(10, 'projecta device title'),
      pjcode: 'projecta',
    });
    await writeStoredConsoleLists({
      ...deviceCopy(10, 'acme device title'),
      pjcode: 'acme',
    });
    const projectaRequests: string[] = [];
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/projects/acme/lists')) {
        return {
          ok: true,
          status: 200,
          json: async () => fullPrsResponse(11, 'acme network title'),
        };
      }
      projectaRequests.push(url);
      return new Promise<never>(() => undefined);
    }) as unknown as typeof fetch;

    const { result, rerender } = renderHook(
      ({ pjcode }: { pjcode: string }) => useConsoleTabData(pjcode),
      { initialProps: { pjcode: 'acme' } },
    );
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'acme network title',
      ),
    );

    rerender({ pjcode: 'projecta' });

    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'projecta device title',
      ),
    );
    expect(result.current.isLoading).toBe(false);
    expect(projectaRequests.length).toBeGreaterThan(0);
  });

  it('settles again when switching from project A to B and back to unchanged project A', async () => {
    await writeStoredConsoleLists({
      ...deviceCopy(10, 'project A device title'),
      pjcode: 'project-a',
    });
    await writeStoredConsoleLists({
      ...deviceCopy(20, 'project B device title'),
      pjcode: 'project-b',
    });
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/details')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            revision: 1,
            mode: 'delta',
            details: [],
            removedDetails: [],
            nextOffset: null,
          }),
        };
      }
      const revision = url.includes('/projects/project-b/') ? 20 : 10;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          revision,
          mode: 'delta',
          tabs: {},
          removedTabs: [],
        }),
      };
    }) as unknown as typeof fetch;

    const { result, rerender } = renderHook(
      ({ pjcode }: { pjcode: string }) => useConsoleTabData(pjcode),
      { initialProps: { pjcode: 'project-a' } },
    );
    await waitFor(() => expect(result.current.isAllTabsSettled).toBe(true));

    rerender({ pjcode: 'project-b' });
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'project B device title',
      ),
    );
    await waitFor(() => expect(result.current.isAllTabsSettled).toBe(true));

    rerender({ pjcode: 'project-a' });
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'project A device title',
      ),
    );
    await waitFor(() => expect(result.current.isAllTabsSettled).toBe(true));
    const isForegroundLoading = !result.current.isAllTabsSettled;
    expect(isForegroundLoading).toBe(false);
  });

  it('keeps showing the device copy offline without an error', async () => {
    await writeStoredConsoleLists(deviceCopy(10, 'Cached title'));
    const offlineFetch = jest.fn(async () => {
      throw new TypeError('offline');
    });
    global.fetch = offlineFetch as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => expect(result.current.snapshots.prs).not.toBeNull());
    await waitFor(() => expect(offlineFetch).toHaveBeenCalled());
    expect(result.current.snapshots.prs?.items[0]?.title).toBe('Cached title');
    expect(result.current.error).toBeNull();
  });

  it('asks only for the changes after the stored revision when the connection returns', async () => {
    await writeStoredConsoleLists(deviceCopy(10, 'Cached title'));
    const calls: FetchCall[] = [];
    global.fetch = serveLists(calls, (url) =>
      url.includes('since=11')
        ? { revision: 11, mode: 'delta', tabs: {}, removedTabs: [] }
        : url.includes('since=10')
          ? {
              revision: 11,
              mode: 'delta',
              tabs: {
                prs: {
                  upserts: [
                    {
                      id: 'item-1',
                      row: {
                        projectItemId: 'item-1',
                        title: 'Fresh title',
                        itemId: 'item-1',
                      },
                    },
                  ],
                },
              },
              removedTabs: [],
            }
          : fullPrsResponse(10, 'Cached title'),
    ) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(calls.some((call) => call.url.includes('/lists'))).toBe(true),
    );
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe(
        'Cached title',
      ),
    );
    await waitFor(() => expect(result.current.lastRefreshedAt).not.toBeNull());
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() =>
      expect(result.current.snapshots.prs?.items[0]?.title).toBe('Fresh title'),
    );
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() =>
      expect(calls.map((call) => call.url)).toContain(
        '/projects/acme/lists?since=11',
      ),
    );
    expect(calls.map((call) => call.url)).toContain(
      '/projects/acme/lists?since=10',
    );
    expect(result.current.snapshots.prs?.fromCache).toBe(false);
    const stored = await readStoredConsoleLists('acme');
    expect(stored?.revision).toBe(11);
    expect(
      buildConsoleTabPayload(
        stored?.tabs.prs as ConsoleStoredLists['tabs'][string],
      ).items,
    ).toEqual([
      { projectItemId: 'item-1', title: 'Fresh title', itemId: 'item-1' },
    ]);
  });

  it('shares one request among overlapping triggers', async () => {
    const calls: FetchCall[] = [];
    let release: (() => void) | null = null;
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/lists/stream')) return { ok: false, status: 404 };
      calls.push({ url });
      if (url.includes('/lists')) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return {
          ok: true,
          status: 200,
          json: async () => fullPrsResponse(10, 'Title'),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    renderHook(() => useConsoleTabData('acme'));
    await waitFor(() => expect(release).not.toBeNull());
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const listRequests = calls.filter((call) => call.url.includes('/lists'));
    expect(listRequests).toHaveLength(1);
    await act(async () => {
      (release as (() => void) | null)?.();
    });
  });

  it('holds back speculative background work while a list request is in flight', async () => {
    let release: (() => void) | null = null;
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/lists')) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return {
          ok: true,
          status: 200,
          json: async () => fullPrsResponse(20, 'Title'),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    renderHook(() => useConsoleTabData('acme'));
    await waitFor(() => expect(release).not.toBeNull());
    const speculativeSlotWhileListInFlight =
      sharedConsoleRequestPriorityGate.tryStartBackground();
    await act(async () => {
      (release as (() => void) | null)?.();
    });
    await waitFor(() => {
      const visibleSlot =
        sharedConsoleRequestPriorityGate.tryStartBackground('visible');
      expect(visibleSlot).not.toBeNull();
      visibleSlot?.();
    });
    expect(speculativeSlotWhileListInFlight).toBeNull();
  });

  it('reports the error when offline and no device copy exists', async () => {
    global.fetch = jest.fn(async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.isLoading).toBe(false);
    expect(result.current.snapshots.prs).toBeNull();
  });
});
