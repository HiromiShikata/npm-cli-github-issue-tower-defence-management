import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  createConsoleApiClient,
  createConsoleLocalCopyReaders,
} from '../lib/consoleApi';
import { syncConsoleProjectDetails } from '../lib/consoleDetailSync';
import {
  readStoredConsoleDetail,
  writeConsoleDetails,
} from '../lib/consoleDeviceStore';
import { seedConsoleItemDetailMemory } from '../lib/consoleItemDetailMemory';
import { consoleStoredPayloadKey } from '../lib/consoleStoredItemDetail';
import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleComment, ConsoleListItem } from '../logic/types';
import type { ConsoleCaches } from './useConsoleCaches';
import { useConsoleItemDetailData } from './useConsoleItemDetailData';

const pullRequestItem = {
  repo: 'o/r',
  number: 1,
  title: 'Pull request',
  url: 'https://github.com/o/r/pull/1',
  nameWithOwner: 'o/r',
  projectItemId: 'PVTI_newer_copy',
  itemId: 'PVTI_newer_copy',
  isPr: true,
  relatedOpenPullRequestUrls: [],
  story: 'Story',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-01-01T00:00:00.000Z',
} as unknown as ConsoleListItem;

const oldComment: ConsoleComment = {
  id: 1,
  author: 'a',
  body: 'old',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const newComment: ConsoleComment = { ...oldComment, body: 'new' };

const failingResource = () =>
  new ResourceCache(async () => {
    throw new Error('offline');
  });

const buildCachesWithFailingNetwork = (): ConsoleCaches =>
  ({
    client: {},
    body: failingResource(),
    comments: failingResource(),
    state: failingResource(),
    crossReferences: failingResource(),
    files: failingResource(),
    commits: failingResource(),
    prStatus: failingResource(),
    relatedPrs: failingResource(),
  }) as unknown as ConsoleCaches;

const commentsPayload = (comments: ConsoleComment[]) => ({
  [consoleStoredPayloadKey('/api/comments', pullRequestItem.url)]: {
    comments,
  },
});

const buildCachesWithLiveComments = (
  comments: ConsoleComment[],
): ConsoleCaches =>
  ({
    ...buildCachesWithFailingNetwork(),
    comments: new ResourceCache(async () => comments),
  }) as unknown as ConsoleCaches;

const installFakeCaches = (): void => {
  const entries = new Map<string, { body: string; headers: Headers }>();
  const cache = {
    match: async (url: string) => {
      const entry = entries.get(url);
      if (entry === undefined) return undefined;
      return {
        headers: entry.headers,
        json: async () => JSON.parse(entry.body),
      };
    },
    put: async (url: string, response: Response) => {
      entries.set(url, {
        body: JSON.stringify(await response.json()),
        headers: response.headers,
      });
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    value: { open: async () => cache },
    configurable: true,
    writable: true,
  });
};

const removeFakeCaches = (): void => {
  Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
};

describe('useConsoleItemDetailData with a copy the sync stored later', () => {
  it('uses a newer prefetched memory detail over an older resource cache copy while offline', async () => {
    const item = {
      ...pullRequestItem,
      url: 'https://github.com/o/r/pull/1?newer-memory',
      projectItemId: 'PVTI_newer_memory',
      itemId: 'PVTI_newer_memory',
    } as ConsoleListItem;
    const newerMemoryComment: ConsoleComment = {
      ...newComment,
      body: 'newest',
    };
    seedConsoleItemDetailMemory(
      item.url,
      'newest body',
      [newerMemoryComment],
      Date.parse('2026-12-22T00:00:00.000Z'),
    );
    const caches = buildCachesWithFailingNetwork();
    caches.body.seed('o/r#1', 'older body');
    caches.comments.seed('o/r#1', [oldComment]);

    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        item,
        'todo-by-human',
        'acme-newer-memory',
      ),
    );

    await waitFor(() => {
      expect(result.current.body).toBe('newest body');
      expect(result.current.comments).toEqual([newerMemoryComment]);
    });
  });

  it('shows the newer synchronized comments over an older in-memory copy while offline', async () => {
    const pjcode = 'acme-newer-copy-offline';
    seedConsoleItemDetailMemory(pullRequestItem.url, 'old body', [oldComment]);
    await syncConsoleProjectDetails({
      pjcode,
      readRevision: async () => 1,
      writeRevision: async () => undefined,
      replaceAll: async () => undefined,
      deleteDetails: async () => undefined,
      writeDetails: writeConsoleDetails,
      fetchPage: async () => ({
        revision: 2,
        mode: 'delta',
        removedDetails: [],
        nextOffset: null,
        details: [
          {
            projectItemId: pullRequestItem.projectItemId,
            revision: 2,
            detail: { payloads: commentsPayload([newComment]) },
          },
        ],
      }),
      signal: new AbortController().signal,
    });
    expect(
      (await readStoredConsoleDetail(pjcode, pullRequestItem.projectItemId))
        ?.revision,
    ).toBe(2);

    const caches = buildCachesWithFailingNetwork();
    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        pullRequestItem,
        'todo-by-human',
        pjcode,
      ),
    );

    await waitFor(() => expect(result.current.comments).toEqual([newComment]));
  });

  it('shows the newer synchronized comment over an older offline response copy', async () => {
    const pjcode = 'acme-newer-copy-response-cache';
    const newerSourceUpdatedAt = new Date(Date.now() + 60_000).toISOString();
    const caches = {
      ...buildCachesWithFailingNetwork(),
      comments: new ResourceCache(
        async () => {
          throw new Error('offline');
        },
        async () => [oldComment],
      ),
    } as ConsoleCaches;
    await writeConsoleDetails(pjcode, [
      {
        projectItemId: pullRequestItem.projectItemId,
        revision: 2,
        detail: {
          sourceUpdatedAt: newerSourceUpdatedAt,
          payloads: commentsPayload([newComment]),
        },
      },
    ]);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        pullRequestItem,
        'todo-by-human',
        pjcode,
      ),
    );

    await waitFor(() => expect(result.current.comments).toEqual([newComment]));
  });

  it('switches an open item to the newer synchronized comments without reopening it', async () => {
    const pjcode = 'acme-newer-copy-open';
    await writeConsoleDetails(pjcode, [
      {
        projectItemId: pullRequestItem.projectItemId,
        revision: 1,
        detail: { payloads: commentsPayload([oldComment]) },
      },
    ]);
    const caches = buildCachesWithFailingNetwork();
    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        pullRequestItem,
        'todo-by-human',
        pjcode,
      ),
    );
    await waitFor(() => expect(result.current.comments).toEqual([oldComment]));

    await act(async () => {
      await writeConsoleDetails(pjcode, [
        {
          projectItemId: pullRequestItem.projectItemId,
          revision: 2,
          detail: { payloads: commentsPayload([newComment]) },
        },
      ]);
    });

    await waitFor(() => expect(result.current.comments).toEqual([newComment]));
  });

  it('switches an open item from an offline response copy to a newer synchronized comment', async () => {
    installFakeCaches();
    const originalFetch = globalThis.fetch;
    const pjcode = 'acme-newer-copy-offline-response';
    const client = createConsoleApiClient();
    const local = createConsoleLocalCopyReaders();
    const itemUrl = pullRequestItem.url;
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ comments: [oldComment] }),
    })) as unknown as typeof fetch;

    try {
      await expect(client.fetchComments(itemUrl)).resolves.toEqual([
        oldComment,
      ]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const sourceUpdatedAt = new Date(Date.now()).toISOString();
      globalThis.fetch = jest.fn(async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch;
      const caches = {
        ...buildCachesWithFailingNetwork(),
        comments: new ResourceCache(
          (url, signal, onNetworkSource, onNetworkFailure) =>
            client.fetchComments(
              url,
              signal,
              onNetworkSource,
              onNetworkFailure,
            ),
          local.readComments,
        ),
      } as ConsoleCaches;
      const { result } = renderHook(() =>
        useConsoleItemDetailData(
          caches,
          pullRequestItem,
          'todo-by-human',
          pjcode,
        ),
      );

      await waitFor(() =>
        expect(result.current.comments).toEqual([oldComment]),
      );
      await act(async () => {
        await writeConsoleDetails(pjcode, [
          {
            projectItemId: pullRequestItem.projectItemId,
            revision: 2,
            detail: {
              sourceUpdatedAt,
              payloads: commentsPayload([newComment]),
            },
          },
        ]);
      });

      await waitFor(() =>
        expect(result.current.comments).toEqual([newComment]),
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      expect(result.current.comments).toEqual([newComment]);
    } finally {
      globalThis.fetch = originalFetch;
      removeFakeCaches();
    }
  });

  it('keeps a newer live comment when an older stored copy arrives later', async () => {
    const pjcode = 'acme-older-copy-late';
    const liveItem = {
      ...pullRequestItem,
      updatedAt: '2026-01-02T00:00:00.000Z',
    } as ConsoleListItem;
    const caches = buildCachesWithLiveComments([newComment]);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, liveItem, 'todo-by-human', pjcode),
    );
    await waitFor(() => expect(result.current.comments).toEqual([newComment]));

    await act(async () => {
      await writeConsoleDetails(pjcode, [
        {
          projectItemId: liveItem.projectItemId,
          revision: 1,
          detail: {
            sourceUpdatedAt: '2026-01-01T00:00:00.000Z',
            payloads: commentsPayload([oldComment]),
          },
        },
      ]);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(result.current.comments).toEqual([newComment]);
  });

  it('keeps a live comment when the board item has no updatedAt and an older stored copy arrives later', async () => {
    const pjcode = 'acme-older-copy-no-live-time';
    const noTimeItem = { ...pullRequestItem } as ConsoleListItem;
    const caches = buildCachesWithLiveComments([newComment]);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, noTimeItem, 'todo-by-human', pjcode),
    );
    await waitFor(() => expect(result.current.comments).toEqual([newComment]));

    await act(async () => {
      await writeConsoleDetails(pjcode, [
        {
          projectItemId: noTimeItem.projectItemId,
          revision: 1,
          detail: {
            sourceUpdatedAt: '2026-01-01T00:00:00.000Z',
            payloads: commentsPayload([oldComment]),
          },
        },
      ]);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(result.current.comments).toEqual([newComment]);
  });

  it('keeps a live comment when the stored copy has the same updatedAt as the live item', async () => {
    const pjcode = 'acme-equal-copy-time';
    const sameTimeItem = {
      ...pullRequestItem,
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as ConsoleListItem;
    const storedComment: ConsoleComment = { ...oldComment, body: 'stored' };
    const caches = buildCachesWithLiveComments([newComment]);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, sameTimeItem, 'todo-by-human', pjcode),
    );
    await waitFor(() => expect(result.current.comments).toEqual([newComment]));

    await act(async () => {
      await writeConsoleDetails(pjcode, [
        {
          projectItemId: sameTimeItem.projectItemId,
          revision: 1,
          detail: {
            sourceUpdatedAt: '2026-01-01T00:00:00.000Z',
            payloads: commentsPayload([storedComment]),
          },
        },
      ]);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(result.current.comments).toEqual([newComment]);
  });

  it('keeps a comment fetched live over the network when an older stored copy arrives and the board item has no updatedAt', async () => {
    const pjcode = 'acme-live-fetch-no-time';
    const caches = buildCachesWithLiveComments([newComment]);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        pullRequestItem,
        'todo-by-human',
        pjcode,
      ),
    );
    await waitFor(() => expect(result.current.comments).toEqual([newComment]));

    await act(async () => {
      await writeConsoleDetails(pjcode, [
        {
          projectItemId: pullRequestItem.projectItemId,
          revision: 1,
          detail: {
            sourceUpdatedAt: '2026-01-01T00:00:00.000Z',
            payloads: commentsPayload([oldComment]),
          },
        },
      ]);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(result.current.comments).toEqual([newComment]);
  });

  it('keeps a comment fetched live over the network when an equal-time stored copy arrives', async () => {
    const pjcode = 'acme-live-fetch-equal-time';
    const sameTimeItem = {
      ...pullRequestItem,
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as ConsoleListItem;
    const caches = buildCachesWithLiveComments([newComment]);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, sameTimeItem, 'todo-by-human', pjcode),
    );
    await waitFor(() => expect(result.current.comments).toEqual([newComment]));

    await act(async () => {
      await writeConsoleDetails(pjcode, [
        {
          projectItemId: sameTimeItem.projectItemId,
          revision: 1,
          detail: {
            sourceUpdatedAt: '2026-01-01T00:00:00.000Z',
            payloads: commentsPayload([oldComment]),
          },
        },
      ]);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(result.current.comments).toEqual([newComment]);
  });

  it('keeps a live comment when the stored detail has no source time and the board item has no updatedAt', async () => {
    const pjcode = 'acme-live-fetch-no-stored-time';
    const noTimeItem = { ...pullRequestItem } as ConsoleListItem;
    const caches = buildCachesWithLiveComments([newComment]);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, noTimeItem, 'todo-by-human', pjcode),
    );
    await waitFor(() => expect(result.current.comments).toEqual([newComment]));

    await act(async () => {
      await writeConsoleDetails(pjcode, [
        {
          projectItemId: noTimeItem.projectItemId,
          revision: 1,
          detail: { payloads: commentsPayload([oldComment]) },
        },
      ]);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(result.current.comments).toEqual([newComment]);
  });
});
