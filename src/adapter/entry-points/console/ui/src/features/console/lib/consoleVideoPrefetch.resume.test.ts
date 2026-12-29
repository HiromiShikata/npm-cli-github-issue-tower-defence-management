import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';
import {
  buildAttachmentMediaUrl,
  storedMediaCacheKeyOf,
} from './attachmentMedia';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import {
  type ConsoleMediaFetch,
  prefetchAttachmentVideos,
} from './consoleVideoPrefetch';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';

const firstPart = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
const secondPart = new Uint8Array([9, 10]);

const flushMicrotasks = async (): Promise<void> => {
  for (let step = 0; step < 50; step += 1) {
    await Promise.resolve();
  }
};

const attachmentKindResponse = (url: string): Response => {
  const source = new URL(url, 'http://localhost').searchParams.get('url');
  const kind = source === videoSource ? 'video' : 'image';
  return {
    ok: true,
    status: 200,
    body: null,
    json: async () => ({ kind }),
  } as unknown as Response;
};

type StreamOptions = {
  status: number;
  headers: Record<string, string>;
  chunks: Uint8Array[];
  holdAfterChunks: boolean;
  signal?: AbortSignal;
  onHold?: () => void;
};

const streamResponse = (options: StreamOptions): Response => {
  let index = 0;
  const reader = {
    read: async (): Promise<
      { done: false; value: Uint8Array } | { done: true; value: undefined }
    > => {
      if (index < options.chunks.length) {
        const value = options.chunks[index];
        index += 1;
        return { done: false, value };
      }
      if (!options.holdAfterChunks) return { done: true, value: undefined };
      options.onHold?.();
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    },
    cancel: async (): Promise<void> => undefined,
  };
  return {
    ok: options.status >= 200 && options.status < 300,
    status: options.status,
    headers: {
      get: (name: string): string | null =>
        options.headers[name.toLowerCase()] ?? null,
    },
    body: { getReader: () => reader },
  } as unknown as Response;
};

const concatenate = (parts: Uint8Array[]): number[] =>
  parts.flatMap((part) => Array.from(part));

type StoredVideo = {
  cacheKey: string;
  chunks: Uint8Array[];
  contentType: string;
};

describe('prefetchAttachmentVideos resumes an interrupted download', () => {
  afterEach(() => {
    resetAttachmentKindCacheForTests();
    jest.restoreAllMocks();
  });

  it('continues from the received bytes with a Range request and stores the whole video', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const mediaRequests: Array<{
      headers: Record<string, string> | undefined;
    }> = [];
    let firstAttemptHeld: () => void = () => undefined;
    const firstAttemptReachedHold = new Promise<void>((resolve) => {
      firstAttemptHeld = resolve;
    });
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (
        url: string,
        signal?: AbortSignal,
        headers?: Record<string, string>,
      ) => {
        if (url.startsWith('/api/attachment-kind')) {
          return attachmentKindResponse(url);
        }
        mediaRequests.push({ headers });
        if (mediaRequests.length === 1) {
          return streamResponse({
            status: 200,
            headers: {
              'content-type': 'video/mp4',
              'content-length': '10',
            },
            chunks: [firstPart],
            holdAfterChunks: true,
            signal,
            onHold: firstAttemptHeld,
          });
        }
        return streamResponse({
          status: 206,
          headers: {
            'content-type': 'video/mp4',
            'content-range': 'bytes 8-9/10',
          },
          chunks: [secondPart],
          holdAfterChunks: false,
          signal,
        });
      },
    );
    const stored: StoredVideo[] = [];

    const prefetchPromise = prefetchAttachmentVideos(
      itemUrl,
      [videoSource],
      fetchUrl,
      gate,
      {
        storeAssembledVideo: async (cacheKey, chunks, contentType) => {
          stored.push({ cacheKey, chunks, contentType });
        },
      },
    );
    await firstAttemptReachedHold;

    const endMediaHold = gate.beginForegroundMedia();
    await flushMicrotasks();
    endMediaHold();
    await prefetchPromise;

    expect(mediaRequests).toHaveLength(2);
    expect(mediaRequests[0].headers?.Range).toBeUndefined();
    expect(mediaRequests[1].headers).toEqual({ Range: 'bytes=8-' });
    expect(stored).toHaveLength(1);
    expect(stored[0].cacheKey).toBe(
      storedMediaCacheKeyOf(buildAttachmentMediaUrl(videoSource, itemUrl)),
    );
    expect(stored[0].contentType).toBe('video/mp4');
    expect(concatenate(stored[0].chunks)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
  });

  it('stores nothing when the video arrived in one response, which the service worker already keeps', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const fetchUrl: ConsoleMediaFetch = jest.fn(async (url: string, signal) => {
      if (url.startsWith('/api/attachment-kind')) {
        return attachmentKindResponse(url);
      }
      return streamResponse({
        status: 200,
        headers: { 'content-type': 'video/mp4' },
        chunks: [firstPart, secondPart],
        holdAfterChunks: false,
        signal,
      });
    });
    const stored: StoredVideo[] = [];

    await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate, {
      storeAssembledVideo: async (cacheKey, chunks, contentType) => {
        stored.push({ cacheKey, chunks, contentType });
      },
    });

    expect(stored).toHaveLength(0);
  });

  it('drops the partial data and stores nothing when the resumed range starts at another byte', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    let attempts = 0;
    let firstAttemptHeld: () => void = () => undefined;
    const firstAttemptReachedHold = new Promise<void>((resolve) => {
      firstAttemptHeld = resolve;
    });
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (url: string, signal?: AbortSignal) => {
        if (url.startsWith('/api/attachment-kind')) {
          return attachmentKindResponse(url);
        }
        attempts += 1;
        if (attempts === 1) {
          return streamResponse({
            status: 200,
            headers: { 'content-type': 'video/mp4' },
            chunks: [firstPart],
            holdAfterChunks: true,
            signal,
            onHold: firstAttemptHeld,
          });
        }
        return streamResponse({
          status: 206,
          headers: {
            'content-type': 'video/mp4',
            'content-range': 'bytes 0-9/10',
          },
          chunks: [secondPart],
          holdAfterChunks: false,
          signal,
        });
      },
    );
    const stored: StoredVideo[] = [];

    const prefetchPromise = prefetchAttachmentVideos(
      itemUrl,
      [videoSource],
      fetchUrl,
      gate,
      {
        storeAssembledVideo: async (cacheKey, chunks, contentType) => {
          stored.push({ cacheKey, chunks, contentType });
        },
      },
    );
    await firstAttemptReachedHold;
    const endMediaHold = gate.beginForegroundMedia();
    await flushMicrotasks();
    endMediaHold();
    await prefetchPromise;

    expect(attempts).toBe(2);
    expect(stored).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(
      'Failed to prefetch an attachment video:',
      expect.any(Error),
    );
  });
  it('stores nothing when the resumed body ends before the announced video size', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    let attempts = 0;
    let firstAttemptHeld: () => void = () => undefined;
    const firstAttemptReachedHold = new Promise<void>((resolve) => {
      firstAttemptHeld = resolve;
    });
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (url: string, signal?: AbortSignal) => {
        if (url.startsWith('/api/attachment-kind')) {
          return attachmentKindResponse(url);
        }
        attempts += 1;
        if (attempts === 1) {
          return streamResponse({
            status: 200,
            headers: { 'content-type': 'video/mp4', 'content-length': '10' },
            chunks: [firstPart],
            holdAfterChunks: true,
            signal,
            onHold: firstAttemptHeld,
          });
        }
        return streamResponse({
          status: 206,
          headers: {
            'content-type': 'video/mp4',
            'content-range': 'bytes 8-9/10',
          },
          chunks: [new Uint8Array([9])],
          holdAfterChunks: false,
          signal,
        });
      },
    );
    const stored: StoredVideo[] = [];

    const prefetchPromise = prefetchAttachmentVideos(
      itemUrl,
      [videoSource],
      fetchUrl,
      gate,
      {
        storeAssembledVideo: async (cacheKey, chunks, contentType) => {
          stored.push({ cacheKey, chunks, contentType });
        },
      },
    );
    await firstAttemptReachedHold;
    const endMediaHold = gate.beginForegroundMedia();
    await flushMicrotasks();
    endMediaHold();
    await prefetchPromise;

    expect(attempts).toBe(2);
    expect(stored).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(
      'Failed to prefetch an attachment video:',
      expect.any(Error),
    );
  });
  it('does not store an error response that answers a resumed request', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    let attempts = 0;
    let firstAttemptHeld: () => void = () => undefined;
    const firstAttemptReachedHold = new Promise<void>((resolve) => {
      firstAttemptHeld = resolve;
    });
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (url: string, signal?: AbortSignal) => {
        if (url.startsWith('/api/attachment-kind')) {
          return attachmentKindResponse(url);
        }
        attempts += 1;
        if (attempts === 1) {
          return streamResponse({
            status: 200,
            headers: { 'content-type': 'video/mp4', 'content-length': '10' },
            chunks: [firstPart],
            holdAfterChunks: true,
            signal,
            onHold: firstAttemptHeld,
          });
        }
        return streamResponse({
          status: 502,
          headers: {
            'content-type': 'application/json',
            'content-length': '2',
          },
          chunks: [new Uint8Array([123, 125])],
          holdAfterChunks: false,
          signal,
        });
      },
    );
    const stored: StoredVideo[] = [];

    const prefetchPromise = prefetchAttachmentVideos(
      itemUrl,
      [videoSource],
      fetchUrl,
      gate,
      {
        storeAssembledVideo: async (cacheKey, chunks, contentType) => {
          stored.push({ cacheKey, chunks, contentType });
        },
      },
    );
    await firstAttemptReachedHold;
    const endMediaHold = gate.beginForegroundMedia();
    await flushMicrotasks();
    endMediaHold();
    await prefetchPromise;

    expect(attempts).toBe(2);
    expect(stored).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(
      'Failed to prefetch an attachment video:',
      expect.any(Error),
    );
  });
});
