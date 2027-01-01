import 'fake-indexeddb/auto';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import * as consoleDeviceStore from '../lib/consoleDeviceStore';
import type { ConsoleListsResponse } from '../lib/consoleListSync';
import { forgetStoredConsoleListsMemory } from '../lib/consoleStoredListsMemory';
import {
  forgetConsoleListSaveQueue,
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

jest.mock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

jest.mock('../lib/consoleTimings', () => ({
  ...jest.requireActual<typeof import('../lib/consoleTimings')>(
    '../lib/consoleTimings',
  ),
  CONSOLE_LIST_STREAM_OPEN_DELAY_MS: 0,
}));

type OpenStream = {
  signal: AbortSignal;
  push: (frame: string) => void;
};

const createStreamServer = () => {
  const opened: OpenStream[] = [];
  const respond = (
    _url: string,
    init: { signal?: AbortSignal } | undefined,
  ): Promise<unknown> => {
    const signal = init?.signal ?? new AbortController().signal;
    const queue: Array<string | null> = [];
    let wake: (() => void) | null = null;
    const notify = (): void => {
      const resume = wake;
      wake = null;
      resume?.();
    };
    signal.addEventListener('abort', () => {
      queue.push(null);
      notify();
    });
    const reader = {
      read: async (): Promise<
        { done: true; value: undefined } | { done: false; value: Uint8Array }
      > => {
        while (queue.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        const next = queue.shift();
        if (next === null || next === undefined) {
          return { done: true, value: undefined };
        }
        return { done: false, value: new Uint8Array(Buffer.from(next)) };
      },
      releaseLock: (): void => undefined,
    };
    opened.push({
      signal,
      push: (frame: string): void => {
        queue.push(frame);
        notify();
      },
    });
    return Promise.resolve({
      ok: true,
      status: 200,
      body: { getReader: () => reader },
    });
  };
  return { opened, respond };
};

const listsResponse = (
  revision: number,
  title: string,
): ConsoleListsResponse => ({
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
          row: { projectItemId: 'item-1', itemId: 'item-1', title },
        },
      ],
    },
  },
});

const streamFrame = (body: ConsoleListsResponse): string =>
  `id: ${body.revision}\nevent: patch\ndata: ${JSON.stringify(body)}\n\n`;

const itemTitle = (result: {
  snapshots: { prs: { items: unknown[] } | null };
}) => (result.snapshots.prs?.items[0] as { title: string } | undefined)?.title;

describe('useConsoleTabData stream save ordering', () => {
  const actualWrite = consoleDeviceStore.writeStoredConsoleLists;
  let streams: ReturnType<typeof createStreamServer>;
  let serverRevision: number;
  let pendingWrites: Array<{
    revision: number;
    resolve: () => void;
    reject: (cause: unknown) => void;
  }>;
  let landedRevisions: number[];

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    forgetConsoleListSaveQueue();
    forgetStoredConsoleListsMemory();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
    streams = createStreamServer();
    serverRevision = 1;
    pendingWrites = [];
    landedRevisions = [];
    jest
      .spyOn(consoleDeviceStore, 'writeStoredConsoleLists')
      .mockImplementation(async (stored) => {
        if (stored.revision === 1) {
          await actualWrite(stored);
          landedRevisions.push(stored.revision);
          return;
        }
        await new Promise<void>((resolve, reject) => {
          pendingWrites.push({ revision: stored.revision, resolve, reject });
        });
        await actualWrite(stored);
        landedRevisions.push(stored.revision);
      });
    global.fetch = jest.fn((url: string, init?: { signal?: AbortSignal }) => {
      if (url.includes('/lists/stream')) return streams.respond(url, init);
      if (!url.includes('/lists')) return new Promise(() => undefined);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () =>
          listsResponse(serverRevision, `Server ${serverRevision}`),
      });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    cleanup();
    jest.restoreAllMocks();
  });

  const openWithInitialLists = async () => {
    const hook = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(itemTitle(hook.result.current)).toBe('Server 1'),
    );
    await waitFor(() => expect(streams.opened).toHaveLength(1));
    return hook;
  };

  it('publishes a stream change before its one-second device save resolves', async () => {
    const hook = await openWithInitialLists();
    const startedAt = Date.now();

    act(() => {
      streams.opened[0]?.push(streamFrame(listsResponse(2, 'Stream 2')));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(itemTitle(hook.result.current)).toBe('Stream 2');
    expect(Date.now() - startedAt).toBeLessThan(200);
    expect(pendingWrites.map(({ revision }) => revision)).toEqual([2]);

    pendingWrites[0]?.resolve();
    await waitFor(() =>
      expect(consoleDeviceStore.writeStoredConsoleLists).toHaveBeenCalledTimes(
        2,
      ),
    );
  });

  it('publishes consecutive stream changes in order and persists the newest list last', async () => {
    const hook = await openWithInitialLists();
    act(() => {
      streams.opened[0]?.push(streamFrame(listsResponse(2, 'Stream 2')));
      streams.opened[0]?.push(streamFrame(listsResponse(3, 'Stream 3')));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(itemTitle(hook.result.current)).toBe('Stream 2');
    expect(pendingWrites.map(({ revision }) => revision)).toEqual([2]);

    pendingWrites[0]?.resolve();
    await waitFor(() =>
      expect(itemTitle(hook.result.current)).toBe('Stream 3'),
    );
    expect(pendingWrites.map(({ revision }) => revision)).toEqual([2, 3]);
    pendingWrites[1]?.resolve();
    await waitFor(async () =>
      expect(
        (await consoleDeviceStore.readStoredConsoleLists('acme'))?.revision,
      ).toBe(3),
    );
  });

  it("displays the next stream change without waiting for the previous change's save", async () => {
    const hook = await openWithInitialLists();
    act(() => {
      streams.opened[0]?.push(streamFrame(listsResponse(2, 'Stream 2')));
    });
    await waitFor(() => expect(pendingWrites).toHaveLength(1));

    act(() => {
      streams.opened[0]?.push(streamFrame(listsResponse(3, 'Stream 3')));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(itemTitle(hook.result.current)).toBe('Stream 3');

    for (const { resolve } of pendingWrites) {
      resolve();
    }
    await waitFor(() =>
      expect(consoleDeviceStore.writeStoredConsoleLists).toHaveBeenCalledTimes(
        3,
      ),
    );
  });

  it('continues displaying stream changes after a save failure and records the failure', async () => {
    const hook = await openWithInitialLists();
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    act(() => {
      streams.opened[0]?.push(streamFrame(listsResponse(2, 'Stream 2')));
    });
    await waitFor(() =>
      expect(itemTitle(hook.result.current)).toBe('Server 1'),
    );
    await waitFor(() => expect(pendingWrites).toHaveLength(1));
    pendingWrites[0]?.reject(new Error('save failed'));
    await waitFor(() =>
      expect(consoleError).toHaveBeenCalledWith(
        'Failed to apply a console list stream patch:',
        expect.any(Error),
      ),
    );

    act(() => {
      streams.opened[0]?.push(streamFrame(listsResponse(3, 'Stream 3')));
    });
    await waitFor(() =>
      expect(itemTitle(hook.result.current)).toBe('Stream 3'),
    );
  });

  it('catches up after closing during a pending save', async () => {
    const hook = await openWithInitialLists();
    act(() => {
      streams.opened[0]?.push(streamFrame(listsResponse(2, 'Stream 2')));
    });
    await waitFor(() => expect(pendingWrites).toHaveLength(1));
    hook.unmount();
    const reopened = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(itemTitle(reopened.result.current)).toBe('Stream 2'),
    );
    reopened.unmount();
  });

  it('keeps a sync write made during a pending stream save behind that save, so the newest list is written last', async () => {
    const hook = await openWithInitialLists();
    landedRevisions.splice(0);
    act(() => {
      streams.opened[0]?.push(streamFrame(listsResponse(2, 'Stream 2')));
    });
    await waitFor(() => expect(pendingWrites).toHaveLength(1));

    serverRevision = 3;
    const refreshed = hook.result.current.refreshSingleTab('prs');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    pendingWrites.find(({ revision }) => revision === 3)?.resolve();
    pendingWrites.find(({ revision }) => revision === 2)?.resolve();
    await waitFor(() =>
      expect(pendingWrites.some(({ revision }) => revision === 3)).toBe(true),
    );
    pendingWrites.find(({ revision }) => revision === 3)?.resolve();
    await refreshed;
    await waitFor(() => expect(landedRevisions).toHaveLength(2));
    expect(landedRevisions.at(-1)).toBe(3);
  });
});
