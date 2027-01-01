import 'fake-indexeddb/auto';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import {
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from '../lib/consoleDeviceStore';
import type { ConsoleListsResponse } from '../lib/consoleListSync';
import { sharedConsoleRequestPriorityGate } from '../lib/consoleRequestPriorityGate';
import {
  forgetStoredConsoleListsMemory,
  rememberStoredConsoleLists,
} from '../lib/consoleStoredListsMemory';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';

let streamOpenDelayMs = 300;

jest.mock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

jest.mock('../lib/consoleTimings', () => ({
  ...jest.requireActual<typeof import('../lib/consoleTimings')>(
    '../lib/consoleTimings',
  ),
  get CONSOLE_LIST_STREAM_OPEN_DELAY_MS() {
    return streamOpenDelayMs;
  },
}));

type OpenStream = {
  url: string;
  signal: AbortSignal;
  push: (frame: string) => void;
};

const createStreamServer = () => {
  const opened: OpenStream[] = [];
  let failNext = false;
  const respond = (
    url: string,
    init: { signal?: AbortSignal } | undefined,
  ): Promise<unknown> => {
    if (failNext) {
      failNext = false;
      return Promise.reject(new TypeError('Failed to fetch'));
    }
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
      url,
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
  return {
    opened,
    respond,
    failNextConnection: (): void => {
      failNext = true;
    },
  };
};

const patchFrame = (body: ConsoleListsResponse): string =>
  `id: ${body.revision}\nevent: patch\ndata: ${JSON.stringify(body)}\n\n`;

const prsDelta = (
  revision: number,
  order: string[],
  upserts: Array<{ id: string; title: string }>,
): ConsoleListsResponse => ({
  revision,
  mode: 'delta',
  removedTabs: [],
  tabs: {
    prs: {
      order,
      upserts: upserts.map(({ id, title }) => ({
        id,
        row: { projectItemId: id, itemId: id, title },
      })),
    },
  },
});

const fullPrsResponse = (revision: number): ConsoleListsResponse => ({
  revision,
  mode: 'full',
  removedTabs: [],
  tabs: {
    prs: {
      document: { statusOptions: [] },
      order: ['item-1', 'item-2'],
      upserts: ['item-1', 'item-2'].map((id) => ({
        id,
        row: { projectItemId: id, itemId: id, title: `Title ${id}` },
      })),
    },
  },
});

const itemIds = (snapshot: { items: unknown[] } | null | undefined): string[] =>
  (snapshot?.items ?? []).map(
    (item) => (item as { projectItemId: string }).projectItemId,
  );

const installFetch = (
  streams: ReturnType<typeof createStreamServer>,
  listRevision: { value: number },
): jest.Mock =>
  jest.fn((url: string, init?: { signal?: AbortSignal }) => {
    if (url.includes('/lists/stream')) return streams.respond(url, init);
    if (!url.includes('/lists')) return new Promise(() => undefined);
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => fullPrsResponse(listRevision.value),
    });
  });

describe('useConsoleTabData stream frames on the open page', () => {
  let streams: ReturnType<typeof createStreamServer>;
  let listRevision: { value: number };

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    forgetStoredConsoleListsMemory();
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = true;
    streams = createStreamServer();
    listRevision = { value: 1 };
    global.fetch = installFetch(
      streams,
      listRevision,
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).__consoleRawFetchForTest = false;
    cleanup();
    streamOpenDelayMs = 300;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('removes a row from the shown list when a removal frame arrives, without waiting for the 45 second refresh', async () => {
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(itemIds(result.current.snapshots.prs)).toEqual([
        'item-1',
        'item-2',
      ]),
    );
    await waitFor(() => expect(streams.opened).toHaveLength(1));

    act(() => {
      streams.opened[0]?.push(patchFrame(prsDelta(2, ['item-2'], [])));
    });

    await waitFor(() =>
      expect(itemIds(result.current.snapshots.prs)).toEqual(['item-2']),
    );
  });

  it('adds a row to the shown list when an addition frame arrives', async () => {
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(itemIds(result.current.snapshots.prs)).toEqual([
        'item-1',
        'item-2',
      ]),
    );
    await waitFor(() => expect(streams.opened).toHaveLength(1));

    act(() => {
      streams.opened[0]?.push(
        patchFrame(
          prsDelta(
            2,
            ['item-1', 'item-2', 'item-3'],
            [{ id: 'item-3', title: 'Title item-3' }],
          ),
        ),
      );
    });

    await waitFor(() =>
      expect(itemIds(result.current.snapshots.prs)).toEqual([
        'item-1',
        'item-2',
        'item-3',
      ]),
    );
  });

  it('opens the stream only after the shown list has had time to load without it', async () => {
    streamOpenDelayMs = 60_000;
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(streams.opened).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(streams.opened).toHaveLength(0);
  });

  it('aborts the stream on unmount', async () => {
    const { result, unmount } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() => expect(streams.opened).toHaveLength(1));
    const stream = streams.opened[0];

    expect(stream?.signal.aborted).toBe(false);
    unmount();

    expect(stream?.signal.aborted).toBe(true);
  });

  it('aborts the open stream for a foreground write and opens a new stream after it ends', async () => {
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() => expect(streams.opened).toHaveLength(1));
    const previous = streams.opened[0];
    let finishWrite!: () => void;

    let write!: Promise<void>;
    act(() => {
      write = sharedConsoleRequestPriorityGate.runForegroundWrite(
        () =>
          new Promise<void>((resolve) => {
            finishWrite = resolve;
          }),
      );
    });

    expect(previous?.signal.aborted).toBe(true);
    finishWrite();
    await act(async () => {
      await write;
    });
    await waitFor(() => expect(streams.opened).toHaveLength(2));
    expect(streams.opened[1]?.url).toBe('/projects/acme/lists/stream?since=1');
    expect(streams.opened[1]?.signal.aborted).toBe(false);
  });

  it('keeps one stream for the page across re-renders of the same project', async () => {
    const { result, rerender } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() => expect(streams.opened).toHaveLength(1));

    rerender();
    rerender();
    act(() => {
      streams.opened[0]?.push(patchFrame(prsDelta(2, ['item-2'], [])));
    });
    await waitFor(() =>
      expect(itemIds(result.current.snapshots.prs)).toEqual(['item-2']),
    );

    expect(streams.opened).toHaveLength(1);
    expect(streams.opened[0]?.signal.aborted).toBe(false);
  });

  it.each([
    { name: 'full refresh', refreshMode: 'full', reconnectAddsSibling: false },
    {
      name: 'delta refresh with a new sibling',
      refreshMode: 'delta',
      reconnectAddsSibling: true,
    },
  ] as const)(
    'keeps every server item and the sibling next after a story write when an older $name finishes after the reconnect patch',
    async ({ refreshMode, reconnectAddsSibling }) => {
      jest.useFakeTimers();
      const storyItem = {
        projectItemId: 'story-item',
        itemId: 'story-item',
        title: 'Documentation story',
        labels: ['story'],
      };
      const siblingItem = {
        projectItemId: 'sibling-item',
        itemId: 'sibling-item',
        title: 'Publish documentation',
        labels: [],
      };
      const initialItems = [storyItem, siblingItem];
      const initialList: ConsoleListsResponse = {
        revision: 1,
        mode: 'full',
        removedTabs: [],
        tabs: {
          'todo-by-human': {
            document: { statusOptions: [] },
            order: initialItems.map((item) => item.projectItemId),
            upserts: initialItems.map((item) => ({
              id: item.projectItemId,
              row: item,
            })),
          },
        },
      };
      const staleRefresh: ConsoleListsResponse =
        refreshMode === 'full'
          ? initialList
          : { revision: 1, mode: 'delta', removedTabs: [], tabs: {} };
      let finishRefresh!: (body: ConsoleListsResponse) => void;
      const refreshBody = new Promise<ConsoleListsResponse>((resolve) => {
        finishRefresh = resolve;
      });
      let listReads = 0;
      global.fetch = jest.fn((url: string, init?: { signal?: AbortSignal }) => {
        if (url.includes('/lists/stream')) return streams.respond(url, init);
        if (!url.includes('/lists')) return new Promise(() => undefined);
        listReads += 1;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => (listReads === 1 ? initialList : refreshBody),
        });
      }) as unknown as typeof fetch;

      const { result } = renderHook(() => useConsoleTabData('acme'));
      await waitFor(() =>
        expect(itemIds(result.current.snapshots['todo-by-human'])).toEqual(
          initialItems.map((item) => item.projectItemId),
        ),
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(300);
      });
      expect(streams.opened).toHaveLength(1);

      let finishDeleteStory!: () => void;
      let deleteStoryWrite!: Promise<void>;
      act(() => {
        deleteStoryWrite = sharedConsoleRequestPriorityGate.runForegroundWrite(
          () =>
            new Promise<void>((resolve) => {
              finishDeleteStory = resolve;
            }),
        );
      });
      expect(streams.opened[0]?.signal.aborted).toBe(true);
      await act(async () => {
        finishDeleteStory();
        await deleteStoryWrite;
      });
      await waitFor(() => expect(streams.opened).toHaveLength(2));
      expect(streams.opened[1]?.url).toBe(
        '/projects/acme/lists/stream?since=1',
      );

      let postWriteRefresh!: Promise<unknown>;
      act(() => {
        postWriteRefresh = result.current.refreshSingleTab('todo-by-human');
      });
      await waitFor(() => expect(listReads).toBe(2));

      const reconnectedSiblingItem = {
        ...siblingItem,
        projectItemId: 'reconnected-sibling-item',
        itemId: 'reconnected-sibling-item',
        title: 'Review documentation',
      };
      const addedItems = reconnectAddsSibling ? [reconnectedSiblingItem] : [];
      const serverItems = [siblingItem, ...addedItems];
      act(() => {
        streams.opened[1]?.push(
          patchFrame({
            revision: 2,
            mode: 'delta',
            removedTabs: [],
            tabs: {
              'todo-by-human': {
                order: serverItems.map((item) => item.projectItemId),
                upserts: addedItems.map((item) => ({
                  id: item.projectItemId,
                  row: item,
                })),
              },
            },
          }),
        );
      });
      await waitFor(() => expect(result.current.streamPatchSeq).toBe(1));
      expect(itemIds(result.current.snapshots['todo-by-human'])).toEqual(
        serverItems.map((item) => item.projectItemId),
      );

      await act(async () => {
        finishRefresh(staleRefresh);
        await postWriteRefresh;
      });

      const stored = await readStoredConsoleLists('acme');
      expect(stored?.revision).toBe(2);
      expect(stored?.tabs['todo-by-human'].order).toEqual(
        serverItems.map((item) => item.projectItemId),
      );
      const shownItems = result.current.snapshots['todo-by-human']?.items ?? [];
      expect({
        nextPendingTitle: shownItems[0]?.title,
        itemIds: itemIds(result.current.snapshots['todo-by-human']),
        count: shownItems.length,
      }).toEqual({
        nextPendingTitle: siblingItem.title,
        itemIds: serverItems.map((item) => item.projectItemId),
        count: serverItems.length,
      });
    },
  );

  it('aborts the stream of the previous project on project change and opens one for the new project', async () => {
    const { result, rerender } = renderHook(
      ({ pjcode }: { pjcode: string }) => useConsoleTabData(pjcode),
      { initialProps: { pjcode: 'acme' } },
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() => expect(streams.opened).toHaveLength(1));
    const previous = streams.opened[0];

    rerender({ pjcode: 'other' });

    await waitFor(() => expect(streams.opened).toHaveLength(2));
    expect(previous?.signal.aborted).toBe(true);
    expect(streams.opened[1]?.url).toBe('/projects/other/lists/stream?since=1');
    expect(streams.opened[1]?.signal.aborted).toBe(false);
  });

  it('opens the stream again after an offline failure, asks only for later patches, and applies them', async () => {
    streams.failNextConnection();
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(itemIds(result.current.snapshots.prs)).toEqual([
        'item-1',
        'item-2',
      ]),
    );

    await waitFor(() => expect(streams.opened).toHaveLength(1), {
      timeout: 3000,
    });
    expect(streams.opened[0]?.url).toBe('/projects/acme/lists/stream?since=1');

    act(() => {
      streams.opened[0]?.push(patchFrame(prsDelta(2, ['item-2'], [])));
    });

    await waitFor(() =>
      expect(itemIds(result.current.snapshots.prs)).toEqual(['item-2']),
    );
  });

  it('keeps a stream removal when an older refresh response finishes after it', async () => {
    jest.useFakeTimers();
    let resolveStaleRefresh!: (response: unknown) => void;
    const staleRefresh = new Promise<unknown>((resolve) => {
      resolveStaleRefresh = resolve;
    });
    let refreshCount = 0;
    global.fetch = jest.fn((url: string, init?: { signal?: AbortSignal }) => {
      if (url.includes('/lists/stream')) return streams.respond(url, init);
      if (!url.includes('/lists')) return new Promise(() => undefined);
      if (!url.includes('?since=')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => fullPrsResponse(5),
        });
      }
      refreshCount += 1;
      if (refreshCount === 1) {
        return staleRefresh.then((body) => ({
          ok: true,
          status: 200,
          json: async () => body,
        }));
      }
      const revision = Number(url.match(/since=(\d+)/)?.[1]);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          revision,
          mode: 'delta',
          removedTabs: [],
          tabs: {},
        }),
      });
    }) as unknown as typeof fetch;

    const { result, unmount } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(itemIds(result.current.snapshots.prs)).toEqual([
        'item-1',
        'item-2',
      ]),
    );
    await act(async () => {
      await jest.advanceTimersByTimeAsync(300);
    });
    await waitFor(() => expect(streams.opened).toHaveLength(1));

    await act(async () => {
      await jest.advanceTimersByTimeAsync(45_000);
    });
    await waitFor(() => expect(refreshCount).toBe(1));

    act(() => {
      streams.opened[0]?.push(patchFrame(prsDelta(7, ['item-2'], [])));
    });
    await waitFor(() =>
      expect(itemIds(result.current.snapshots.prs)).toEqual(['item-2']),
    );

    resolveStaleRefresh(fullPrsResponse(6));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const storedAfterStaleRefresh = await readStoredConsoleLists('acme');
    expect(storedAfterStaleRefresh?.revision).toBe(7);
    expect(
      itemIds(
        storedAfterStaleRefresh === null
          ? null
          : {
              items: storedAfterStaleRefresh.tabs.prs.order.map(
                (id) => storedAfterStaleRefresh.tabs.prs.rows[id],
              ),
            },
      ),
    ).toEqual(['item-2']);

    unmount();
    const reloaded = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() =>
      expect(itemIds(reloaded.result.current.snapshots.prs)).toEqual([
        'item-2',
      ]),
    );
    await waitFor(() => expect(streams.opened).toHaveLength(2));

    act(() => {
      streams.opened[1]?.push(
        patchFrame(
          prsDelta(
            8,
            ['item-2', 'item-3'],
            [{ id: 'item-3', title: 'Title item-3' }],
          ),
        ),
      );
    });
    await waitFor(() =>
      expect(itemIds(reloaded.result.current.snapshots.prs)).toEqual([
        'item-2',
        'item-3',
      ]),
    );
    reloaded.unmount();
    jest.useRealTimers();
  });

  it.each([
    [5, 'Equal revision title'],
    [6, 'Newer revision title'],
  ] as const)(
    'applies a refresh response with a %s revision',
    async (revision, title) => {
      const stored = {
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
                itemId: 'item-1',
                title: 'Cached title',
              },
            },
          },
        },
      };
      await writeStoredConsoleLists(stored);
      rememberStoredConsoleLists(stored);
      global.fetch = jest.fn((url: string) => {
        if (url.includes('/lists/stream')) {
          return Promise.resolve({ ok: false, status: 404 });
        }
        if (url.includes('/lists')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              revision,
              mode: 'delta',
              removedTabs: [],
              tabs: {
                prs: {
                  upserts: [
                    {
                      id: 'item-1',
                      row: {
                        projectItemId: 'item-1',
                        itemId: 'item-1',
                        title,
                      },
                    },
                  ],
                },
              },
            }),
          });
        }
        return new Promise(() => undefined);
      }) as unknown as typeof fetch;

      const { result, unmount } = renderHook(() => useConsoleTabData('acme'));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await act(async () => {
        await result.current.refreshSingleTab('prs');
      });
      await waitFor(() =>
        expect(result.current.snapshots.prs?.items[0]?.title).toBe(title),
      );
      unmount();
    },
  );
});
