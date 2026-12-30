import { renderHook } from '@testing-library/react';

const sharedReact = jest.requireActual('react');

import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleListItem } from '../logic/types';
import type { ConsoleCaches } from './useConsoleCaches';

const imageSource = 'https://github.com/user-attachments/assets/image-1';
const videoSource = 'https://github.com/user-attachments/assets/video-1';

const mediaSourceOf = (url: string): string | null =>
  new URL(url, 'http://localhost').searchParams.get('url');

const makeItem = (number: number): ConsoleListItem => ({
  number,
  title: `Item ${number}`,
  url: `https://github.com/o/r/issues/${number}`,
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: `PVTI_${number}`,
  itemId: `PVTI_${number}`,
  isPr: false,
  relatedOpenPullRequestUrls: [],
  story: 'Story',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-10T00:00:00.000Z',
});

const buildCaches = (): ConsoleCaches => {
  const never = () => new Promise<never>(() => {});
  return {
    client: {} as ConsoleCaches['client'],
    body: new ResourceCache<string>(never),
    comments: new ResourceCache(never),
    crossReferences: new ResourceCache(never),
    files: new ResourceCache(never),
    commits: new ResourceCache(never),
    relatedPrs: new ResourceCache(never),
    state: new ResourceCache(never),
    prStatus: new ResourceCache(never),
  };
};

const flushMicrotasks = async (): Promise<void> => {
  for (let step = 0; step < 100; step += 1) await Promise.resolve();
};

type StoredResponse = {
  headers: { get: (name: string) => string | null };
  json: () => Promise<unknown>;
};

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name === 'content-type' ? 'application/json' : null,
    },
    json: async () => body,
    blob: async () => new Blob(),
  }) as unknown as Response;

const videoResponse = (bytes: Uint8Array, signal?: AbortSignal): Response => {
  let read = false;
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) => {
        if (name === 'content-type') return 'video/mp4';
        if (name === 'content-length') return String(bytes.byteLength);
        return null;
      },
    },
    body: {
      getReader: () => ({
        read: async () => {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          if (read) return { done: true, value: undefined };
          read = true;
          return { done: false, value: bytes };
        },
        cancel: async () => undefined,
      }),
    },
  } as unknown as Response;
};

const installCacheStorage = (): Map<string, StoredResponse> => {
  const entries = new Map<string, StoredResponse>();
  const cache = {
    match: async (key: string) => entries.get(key),
    put: async (key: string, response: StoredResponse) => {
      entries.set(key, response);
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { open: async () => cache },
  });
  return entries;
};

const installImageLoading = (): void => {
  class TestImage {
    src = '';
  }
  Object.defineProperty(globalThis, 'Image', {
    configurable: true,
    value: TestImage,
  });
};

const setupModules = () => {
  jest.resetModules();
  jest.doMock('react', () => sharedReact);
  const { enqueueConsoleItemDetailPrefetch } =
    require('../lib/consoleItemDetailPrefetch') as typeof import('../lib/consoleItemDetailPrefetch');
  const { useConsoleDetailPrefetch } =
    require('./useConsoleDetailPrefetch') as typeof import('./useConsoleDetailPrefetch');
  return { enqueueConsoleItemDetailPrefetch, useConsoleDetailPrefetch };
};

const payloadOf = (items: ConsoleListItem[]) => ({
  items: items.map((item) => ({
    url: item.url,
    number: item.number,
    title: item.title,
    isPr: false,
  })),
});

describe('useConsoleDetailPrefetch video resume on return', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('requests and stores a video again after its failed run and a return to the task', async () => {
    const stored = installCacheStorage();
    installImageLoading();
    const taskA = makeItem(1);
    const taskB = makeItem(2);
    let allowVideo = false;
    const mediaRequests: string[] = [];
    const imageRequests: string[] = [];
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/itembody'))
          return jsonResponse({ body: `${imageSource}\n${videoSource}` });
        if (url.startsWith('/api/comments'))
          return jsonResponse({ comments: [] });
        if (url.startsWith('/api/issuetitle')) return jsonResponse({});
        if (url.startsWith('/api/attachment-kind'))
          return jsonResponse({
            kind: url.includes(encodeURIComponent(videoSource))
              ? 'video'
              : 'image',
          });
        if (
          url.startsWith('/api/media') &&
          mediaSourceOf(url) !== videoSource
        ) {
          imageRequests.push(url);
          return jsonResponse({});
        }
        if (url.startsWith('/api/media')) {
          mediaRequests.push(
            `${url}|${init?.headers === undefined ? '' : JSON.stringify(init.headers)}`,
          );
          if (!allowVideo) return { ok: false, status: 503 } as Response;
          return videoResponse(new Uint8Array([1, 2, 3]));
        }
        return jsonResponse({});
      },
    ) as typeof fetch;

    const { enqueueConsoleItemDetailPrefetch, useConsoleDetailPrefetch } =
      setupModules();
    enqueueConsoleItemDetailPrefetch(payloadOf([taskA]), 'workflow-blocker');
    renderHook(
      ({ selectedItem }) =>
        useConsoleDetailPrefetch(buildCaches(), selectedItem, [taskA, taskB]),
      { initialProps: { selectedItem: taskA } },
    );
    await flushMicrotasks();
    allowVideo = true;
    const { rerender } = renderHook(
      ({ selectedItem }) =>
        useConsoleDetailPrefetch(buildCaches(), selectedItem, [taskA, taskB]),
      { initialProps: { selectedItem: taskB } },
    );
    rerender({ selectedItem: taskA });
    await flushMicrotasks();

    expect(imageRequests).toHaveLength(1);
    expect(mediaRequests.length).toBeGreaterThanOrEqual(2);
    expect(
      [...stored.keys()].some(
        (key) => key.startsWith('/api/media?url=') && key.includes('video-1'),
      ),
    ).toBe(true);
  });

  it('keeps one in-flight video request while returning to the task', async () => {
    installCacheStorage();
    installImageLoading();
    const taskA = makeItem(1);
    const taskB = makeItem(2);
    let releaseVideo: (() => void) | undefined;
    const videoStarted = new Promise<void>((resolve) => {
      releaseVideo = resolve;
    });
    const mediaRequests: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/itembody'))
        return jsonResponse({ body: `${imageSource}\n${videoSource}` });
      if (url.startsWith('/api/comments'))
        return jsonResponse({ comments: [] });
      if (url.startsWith('/api/attachment-kind'))
        return jsonResponse({ kind: 'video' });
      if (url.startsWith('/api/media') && mediaSourceOf(url) !== videoSource)
        return jsonResponse({});
      if (url.startsWith('/api/media') && mediaSourceOf(url) === videoSource) {
        mediaRequests.push(url);
        await videoStarted;
        return videoResponse(new Uint8Array([1, 2, 3]));
      }
      return jsonResponse({});
    }) as typeof fetch;
    const { enqueueConsoleItemDetailPrefetch, useConsoleDetailPrefetch } =
      setupModules();
    enqueueConsoleItemDetailPrefetch(payloadOf([taskA]), 'workflow-blocker');
    const { rerender } = renderHook(
      ({ selectedItem }) =>
        useConsoleDetailPrefetch(buildCaches(), selectedItem, [taskA, taskB]),
      { initialProps: { selectedItem: taskA } },
    );
    await flushMicrotasks();
    rerender({ selectedItem: taskB });
    rerender({ selectedItem: taskA });
    await flushMicrotasks();
    expect(mediaRequests).toHaveLength(1);
    releaseVideo?.();
    await flushMicrotasks();
  });

  it('does not request a non-open task video while its images remain pending', async () => {
    installCacheStorage();
    installImageLoading();
    const taskA = makeItem(1);
    const taskB = makeItem(2);
    const mediaRequests: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/itembody'))
        return jsonResponse({ body: `${imageSource}\n${videoSource}` });
      if (url.startsWith('/api/comments'))
        return jsonResponse({ comments: [] });
      if (url.startsWith('/api/attachment-kind'))
        return jsonResponse({ kind: 'video' });
      if (url.startsWith('/api/media') && mediaSourceOf(url) !== videoSource)
        return new Promise<Response>(() => {});
      if (url.startsWith('/api/media') && mediaSourceOf(url) === videoSource) {
        mediaRequests.push(url);
        return videoResponse(new Uint8Array([1]));
      }
      return jsonResponse({});
    }) as typeof fetch;
    const { enqueueConsoleItemDetailPrefetch, useConsoleDetailPrefetch } =
      setupModules();
    enqueueConsoleItemDetailPrefetch(payloadOf([taskB]), 'workflow-blocker');
    renderHook(
      ({ selectedItem }) =>
        useConsoleDetailPrefetch(buildCaches(), selectedItem, [taskA, taskB]),
      { initialProps: { selectedItem: taskA } },
    );
    await flushMicrotasks();

    expect(
      mediaRequests.filter((url) =>
        url.includes(encodeURIComponent(videoSource)),
      ),
    ).toHaveLength(0);
  });
});
