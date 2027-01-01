import { renderHook, waitFor } from '@testing-library/react';

const sharedReact = jest.requireActual('react');

import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleListItem } from '../logic/types';
import type { ConsoleCaches } from './useConsoleCaches';

const imageSource = 'https://github.com/user-attachments/assets/image-1';
const videoSource = 'https://github.com/user-attachments/assets/video-1';
const itemBody = `![image](${imageSource})\n${imageSource}\n${videoSource}`;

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

const videoResponse = (
  bytes: Uint8Array,
  signal?: AbortSignal,
  status = 200,
  contentRange?: string,
  onComplete?: () => void,
): Response => {
  let read = false;
  return {
    ok: true,
    status,
    headers: {
      get: (name: string) => {
        if (name === 'content-type') return 'video/mp4';
        if (name === 'content-length') return String(bytes.byteLength);
        if (name === 'content-range') return contentRange ?? null;
        return null;
      },
    },
    body: {
      getReader: () => ({
        read: async () => {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          if (read) {
            onComplete?.();
            return { done: true, value: undefined };
          }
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
    window.localStorage.clear();
    jest.restoreAllMocks();
    jest.resetModules();
  });

  it('requests and stores a video again after its failed run and a return to the task', async () => {
    const stored = installCacheStorage();
    installImageLoading();
    const taskA = makeItem(1);
    const taskB = makeItem(2);
    let allowVideo = false;
    let successfulVideoResponses = 0;
    const mediaRequests: string[] = [];
    const imageRequests: string[] = [];
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/itembody'))
          return jsonResponse({ body: itemBody });
        if (url.startsWith('/api/comments'))
          return jsonResponse({ comments: [] });
        if (url.startsWith('/api/issuetitle')) return jsonResponse({});
        if (url.startsWith('/api/attachment-kind'))
          return jsonResponse({
            kind:
              new URL(url, 'http://localhost').searchParams.get('url') ===
              videoSource
                ? 'video'
                : 'image',
          });
        if (url.startsWith('/api/img')) {
          imageRequests.push(url);
          return jsonResponse({});
        }
        if (url.startsWith('/api/media')) {
          mediaRequests.push(
            `${url}|${init?.headers === undefined ? '' : JSON.stringify(init.headers)}`,
          );
          if (!allowVideo) return { ok: false, status: 503 } as Response;
          successfulVideoResponses += 1;
          return successfulVideoResponses === 1
            ? videoResponse(new Uint8Array([1]), undefined, 206, 'bytes 0-0/3')
            : videoResponse(
                new Uint8Array([2, 3]),
                undefined,
                206,
                'bytes 1-2/3',
              );
        }
        return jsonResponse({});
      },
    ) as typeof fetch;

    const { enqueueConsoleItemDetailPrefetch, useConsoleDetailPrefetch } =
      setupModules();
    enqueueConsoleItemDetailPrefetch(payloadOf([taskA]), 'workflow-blocker');
    const taskAHook = renderHook(
      ({ selectedItem }) =>
        useConsoleDetailPrefetch(buildCaches(), selectedItem, [taskA, taskB]),
      { initialProps: { selectedItem: taskA } },
    );
    await waitFor(() => {
      expect(imageRequests).toHaveLength(1);
      expect(imageRequests[0]).toContain(encodeURIComponent(imageSource));
      expect(mediaRequests).toHaveLength(1);
    });
    allowVideo = true;
    const taskBHook = renderHook(
      ({ selectedItem }) =>
        useConsoleDetailPrefetch(buildCaches(), selectedItem, [taskA, taskB]),
      { initialProps: { selectedItem: taskB } },
    );
    taskBHook.rerender({ selectedItem: taskA });

    await waitFor(() => {
      expect(mediaRequests).toHaveLength(3);
      expect(
        [...stored.keys()].some(
          (key) => key.startsWith('/api/media?url=') && key.includes('video-1'),
        ),
      ).toBe(true);
    });
    taskBHook.unmount();
    taskAHook.unmount();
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
    let videoCompletedResolve: (() => void) | undefined;
    const videoCompleted = new Promise<void>((resolve) => {
      videoCompletedResolve = resolve;
    });
    const mediaRequests: string[] = [];
    const imageRequests: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/itembody'))
        return jsonResponse({ body: itemBody });
      if (url.startsWith('/api/comments'))
        return jsonResponse({ comments: [] });
      if (url.startsWith('/api/attachment-kind'))
        return jsonResponse({
          kind:
            new URL(url, 'http://localhost').searchParams.get('url') ===
            videoSource
              ? 'video'
              : 'image',
        });
      if (url.startsWith('/api/img')) {
        imageRequests.push(url);
        return jsonResponse({});
      }
      if (url.startsWith('/api/media') && mediaSourceOf(url) === videoSource) {
        mediaRequests.push(url);
        await videoStarted;
        return videoResponse(
          new Uint8Array([1, 2, 3]),
          undefined,
          200,
          undefined,
          videoCompletedResolve,
        );
      }
      return jsonResponse({});
    }) as typeof fetch;
    const { enqueueConsoleItemDetailPrefetch, useConsoleDetailPrefetch } =
      setupModules();
    enqueueConsoleItemDetailPrefetch(payloadOf([taskA]), 'workflow-blocker');
    const hook = renderHook(
      ({ selectedItem }) =>
        useConsoleDetailPrefetch(buildCaches(), selectedItem, [taskA, taskB]),
      { initialProps: { selectedItem: taskA } },
    );
    await waitFor(() => {
      expect(imageRequests).toHaveLength(1);
      expect(imageRequests[0]).toContain(encodeURIComponent(imageSource));
      expect(mediaRequests).toHaveLength(1);
    });
    hook.rerender({ selectedItem: taskB });
    hook.rerender({ selectedItem: taskA });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mediaRequests).toHaveLength(1);
    releaseVideo?.();
    await videoCompleted;
    expect(mediaRequests).toHaveLength(1);
    hook.unmount();
  });

  it('does not request a non-open task video while its images remain pending', async () => {
    installCacheStorage();
    installImageLoading();
    const taskA = makeItem(1);
    const taskB = makeItem(2);
    const mediaRequests: string[] = [];
    const imageRequests: string[] = [];
    let releaseImage: (() => void) | undefined;
    let videoCompletedResolve: (() => void) | undefined;
    const videoCompleted = new Promise<void>((resolve) => {
      videoCompletedResolve = resolve;
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/itembody'))
        return jsonResponse({ body: itemBody });
      if (url.startsWith('/api/comments'))
        return jsonResponse({ comments: [] });
      if (url.startsWith('/api/attachment-kind'))
        return jsonResponse({
          kind:
            new URL(url, 'http://localhost').searchParams.get('url') ===
            videoSource
              ? 'video'
              : 'image',
        });
      if (url.startsWith('/api/img')) {
        imageRequests.push(url);
        return new Promise<Response>((resolve) => {
          releaseImage = () => resolve(jsonResponse({}));
        });
      }
      if (url.startsWith('/api/media') && mediaSourceOf(url) === videoSource) {
        mediaRequests.push(url);
        return videoResponse(
          new Uint8Array([1]),
          undefined,
          200,
          undefined,
          videoCompletedResolve,
        );
      }
      return jsonResponse({});
    }) as typeof fetch;
    const { enqueueConsoleItemDetailPrefetch, useConsoleDetailPrefetch } =
      setupModules();
    enqueueConsoleItemDetailPrefetch(payloadOf([taskB]), 'workflow-blocker');
    const hook = renderHook(
      ({ selectedItem }) =>
        useConsoleDetailPrefetch(buildCaches(), selectedItem, [taskA, taskB]),
      { initialProps: { selectedItem: taskA } },
    );
    await waitFor(() => {
      expect(imageRequests).toHaveLength(1);
      expect(imageRequests[0]).toContain(encodeURIComponent(imageSource));
      expect(
        mediaRequests.filter((url) =>
          url.includes(encodeURIComponent(videoSource)),
        ),
      ).toHaveLength(0);
    });
    releaseImage?.();
    await waitFor(() => expect(mediaRequests).toHaveLength(1));
    await videoCompleted;
    hook.unmount();
  });
});
