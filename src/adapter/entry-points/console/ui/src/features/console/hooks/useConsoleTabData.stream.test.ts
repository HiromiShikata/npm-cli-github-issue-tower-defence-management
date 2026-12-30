import 'fake-indexeddb/auto';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import type { ConsoleListsResponse } from '../lib/consoleListSync';
import {
  forgetInFlightConsoleListRequests,
  useConsoleTabData,
} from './useConsoleTabData';
import { sharedConsoleRequestPriorityGate } from '../lib/consoleRequestPriorityGate';

jest.mock('../lib/consoleTimings', () => ({
  ...jest.requireActual<typeof import('../lib/consoleTimings')>(
    '../lib/consoleTimings',
  ),
  CONSOLE_LIST_STREAM_OPEN_DELAY_MS: 300,
}));

type OpenStream = {
  url: string;
  signal: AbortSignal;
  push: (frame: string) => void;
};

/** A controllable event stream: the test pushes frames and the hook reads them as they arrive. */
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
    const { result } = renderHook(() => useConsoleTabData('acme'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(streams.opened).toHaveLength(0);
    await waitFor(() => expect(streams.opened).toHaveLength(1));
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
});
