import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import {
  type ConsoleMediaFetch,
  prefetchAttachmentVideos,
} from './consoleVideoPrefetch';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';
const content = Uint8Array.from({ length: 201 }, (_, index) => index + 1);
const chunkSize = 5;
const interruptionCount = 20;

const attachmentKindResponse = (url: string): Response =>
  ({
    ok: true,
    status: 200,
    body: null,
    json: async () => ({
      kind:
        new URL(url, 'http://localhost').searchParams.get('url') === videoSource
          ? 'video'
          : 'image',
    }),
  }) as unknown as Response;

const abortError = (): DOMException =>
  new DOMException('Aborted', 'AbortError');

type StoredVideo = {
  chunks: Uint8Array[];
  contentType: string;
};

describe('prefetchAttachmentVideos partial range responses', () => {
  afterEach(() => {
    resetAttachmentKindCacheForTests();
    jest.restoreAllMocks();
  });

  it('follows every partial response through repeated foreground interruptions and stores the whole video', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const requestStarts: number[] = [];
    const stored: StoredVideo[] = [];
    let remainingInterruptions = interruptionCount;
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (
        url: string,
        signal?: AbortSignal,
        headers?: Record<string, string>,
      ) => {
        if (url.startsWith('/api/attachment-kind')) {
          return attachmentKindResponse(url);
        }
        const requestedStart =
          headers?.Range === undefined
            ? 0
            : Number(/^bytes=(\d+)-$/.exec(headers.Range)?.[1]);
        requestStarts.push(requestedStart);
        const responseEnd = Math.min(
          requestedStart + chunkSize,
          content.byteLength,
        );
        let position = requestedStart;
        let interrupted = false;
        return {
          ok: true,
          status: requestedStart === 0 ? 200 : 206,
          headers: {
            get: (name: string): string | null => {
              const key = name.toLowerCase();
              if (key === 'content-type') return 'video/mp4';
              if (key === 'content-length') return String(content.byteLength);
              if (key === 'content-range') {
                return `bytes ${requestedStart}-${responseEnd - 1}/${content.byteLength}`;
              }
              return null;
            },
          },
          body: {
            getReader: () => ({
              read: async () => {
                if (signal?.aborted === true) throw abortError();
                if (position >= responseEnd) {
                  if (!interrupted && remainingInterruptions > 0) {
                    interrupted = true;
                    remainingInterruptions -= 1;
                    gate.beginForegroundMedia()();
                    throw abortError();
                  }
                  return { done: true, value: undefined };
                }
                const value = content.slice(position, responseEnd);
                position = responseEnd;
                return { done: false, value };
              },
              cancel: async (): Promise<void> => undefined,
            }),
          },
        } as unknown as Response;
      },
    );

    await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate, {
      storeAssembledVideo: async (_cacheKey, chunks, contentType) => {
        stored.push({ chunks, contentType });
      },
    });

    expect(requestStarts).toEqual(
      Array.from(
        { length: Math.ceil(content.byteLength / chunkSize) },
        (_, index) => index * chunkSize,
      ),
    );
    expect(remainingInterruptions).toBe(0);
    expect(stored).toHaveLength(1);
    expect(stored[0].contentType).toBe('video/mp4');
    expect(stored[0].chunks.flatMap((chunk) => Array.from(chunk))).toEqual(
      Array.from(content),
    );
  });

  it('gives up without storing data when a resumed response advances zero bytes', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const stored: StoredVideo[] = [];
    let mediaAttempts = 0;
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (
        url: string,
        _signal?: AbortSignal,
        headers?: Record<string, string>,
      ) => {
        if (url.startsWith('/api/attachment-kind')) {
          return attachmentKindResponse(url);
        }
        mediaAttempts += 1;
        if (mediaAttempts === 1) {
          let initialRead = false;
          return {
            ok: true,
            status: 200,
            headers: {
              get: (name: string): string | null =>
                name.toLowerCase() === 'content-length'
                  ? String(content.byteLength)
                  : 'video/mp4',
            },
            body: {
              getReader: () => ({
                read: async () => {
                  if (initialRead) return { done: true, value: undefined };
                  initialRead = true;
                  return { done: false, value: content.slice(0, chunkSize) };
                },
                cancel: async (): Promise<void> => undefined,
              }),
            },
          } as unknown as Response;
        }
        const requestedStart = Number(
          /^bytes=(\d+)-$/.exec(headers?.Range ?? '')?.[1],
        );
        return {
          ok: true,
          status: 206,
          headers: {
            get: (name: string): string | null => {
              const key = name.toLowerCase();
              if (key === 'content-type') return 'video/mp4';
              if (key === 'content-range') {
                return `bytes ${requestedStart}-${content.byteLength - 1}/${content.byteLength}`;
              }
              return null;
            },
          },
          body: {
            getReader: () => ({
              read: async () => ({ done: true, value: undefined }),
              cancel: async (): Promise<void> => undefined,
            }),
          },
        } as unknown as Response;
      },
    );

    await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate, {
      storeAssembledVideo: async (_cacheKey, chunks, contentType) => {
        stored.push({ chunks, contentType });
      },
    });

    expect(stored).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(
      'Failed to prefetch an attachment video:',
      expect.any(Error),
    );
  });

  it('gives up without storing data when a resumed response starts elsewhere', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const requestStarts: number[] = [];
    const stored: StoredVideo[] = [];
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (
        url: string,
        _signal?: AbortSignal,
        headers?: Record<string, string>,
      ) => {
        if (url.startsWith('/api/attachment-kind')) {
          return attachmentKindResponse(url);
        }
        const requestedStart =
          headers?.Range === undefined
            ? 0
            : Number(/^bytes=(\d+)-$/.exec(headers.Range)?.[1]);
        requestStarts.push(requestedStart);
        if (requestedStart === 0) {
          let initialRead = false;
          return {
            ok: true,
            status: 200,
            headers: {
              get: (name: string): string | null =>
                name.toLowerCase() === 'content-length'
                  ? String(content.byteLength)
                  : 'video/mp4',
            },
            body: {
              getReader: () => ({
                read: async () => {
                  if (initialRead) {
                    const releaseMediaHold = gate.beginForegroundMedia();
                    releaseMediaHold();
                    throw abortError();
                  }
                  initialRead = true;
                  return { done: false, value: content.slice(0, 1) };
                },
                cancel: async (): Promise<void> => undefined,
              }),
            },
          } as unknown as Response;
        }
        let resumedRead = false;
        return {
          ok: true,
          status: 206,
          headers: {
            get: (name: string): string | null => {
              const key = name.toLowerCase();
              if (key === 'content-type') return 'video/mp4';
              if (key === 'content-range') {
                return `bytes 2-${content.byteLength - 1}/${content.byteLength}`;
              }
              return null;
            },
          },
          body: {
            getReader: () => ({
              read: async () => {
                if (resumedRead) return { done: true, value: undefined };
                resumedRead = true;
                return { done: false, value: content.slice(1) };
              },
              cancel: async (): Promise<void> => undefined,
            }),
          },
        } as unknown as Response;
      },
    );

    await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate, {
      storeAssembledVideo: async (_cacheKey, chunks, contentType) => {
        stored.push({ chunks, contentType });
      },
    });

    expect(requestStarts).toEqual([0, 1]);
    expect(stored).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(
      'Failed to prefetch an attachment video:',
      expect.any(Error),
    );
  });
});
