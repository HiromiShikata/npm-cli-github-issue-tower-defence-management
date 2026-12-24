import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';
import {
  createConsoleRequestPriorityGate,
  type ConsoleRequestPriorityGate,
} from './consoleRequestPriorityGate';
import {
  type ConsoleMediaFetch,
  prefetchAttachmentVideos,
} from './consoleVideoPrefetch';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';
const cachedVideoSource =
  'https://github.com/user-attachments/assets/cached-clip-1';
const imageSource = 'https://github.com/user-attachments/assets/diagram-1';

const fakeResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    body: null,
    json: async () => body,
  }) as unknown as Response;

const attachmentKindForUrl = (url: string): Response => {
  const source = new URL(url, 'http://localhost').searchParams.get('url');
  return fakeResponse({
    kind:
      source === videoSource || source === cachedVideoSource
        ? 'video'
        : 'image',
  });
};

const prefetchGatedVideos = prefetchAttachmentVideos as unknown as (
  itemUrl: string,
  sources: readonly string[],
  fetchUrl: ConsoleMediaFetch,
  gate: ConsoleRequestPriorityGate,
) => Promise<void>;

describe('prefetchAttachmentVideos priority gate integration', () => {
  afterEach(() => {
    resetAttachmentKindCacheForTests();
    delete (globalThis as { caches?: unknown }).caches;
  });

  it('waits for an active media hold before starting a video download', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const endMediaHold = gate.beginForegroundMedia();
    const mediaRequests: string[] = [];
    const fetchUrl: ConsoleMediaFetch = jest.fn(async (url: string) => {
      if (url.startsWith('/api/attachment-kind')) {
        return attachmentKindForUrl(url);
      }
      mediaRequests.push(url);
      return fakeResponse(null);
    });

    const prefetchPromise = prefetchGatedVideos(
      itemUrl,
      [videoSource],
      fetchUrl,
      gate,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mediaRequests).toHaveLength(0);
    endMediaHold();
    await prefetchPromise;

    expect(mediaRequests).toHaveLength(1);
  });

  it('aborts an in-flight video download for a media hold and retries it afterward', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const signals: Array<AbortSignal | undefined> = [];
    const mediaRequests: string[] = [];
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (url: string, signal?: AbortSignal) => {
        if (url.startsWith('/api/attachment-kind')) {
          return attachmentKindForUrl(url);
        }
        mediaRequests.push(url);
        signals.push(signal);
        if (mediaRequests.length === 1) {
          await new Promise<void>((resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
            setTimeout(resolve, 100);
          });
        }
        return fakeResponse(null);
      },
    );

    const prefetchPromise = prefetchGatedVideos(
      itemUrl,
      [videoSource],
      fetchUrl,
      gate,
    );
    for (let attempt = 0; attempt < 10 && signals.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    const endMediaHold = gate.beginForegroundMedia();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(signals[0]?.aborted).toBe(true);

    endMediaHold();
    await prefetchPromise;

    expect(mediaRequests).toHaveLength(2);
  });

  it('fetches only uncached video-kind sources', async () => {
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        open: async () => ({
          match: async (key: string) =>
            key.includes(encodeURIComponent(cachedVideoSource))
              ? fakeResponse(null)
              : undefined,
        }),
      },
    });
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const mediaRequests: string[] = [];
    const fetchUrl: ConsoleMediaFetch = jest.fn(async (url: string) => {
      if (url.startsWith('/api/attachment-kind')) {
        return attachmentKindForUrl(url);
      }
      mediaRequests.push(url);
      return fakeResponse(null);
    });

    await prefetchGatedVideos(
      itemUrl,
      [imageSource, cachedVideoSource, videoSource],
      fetchUrl,
      gate,
    );

    expect(mediaRequests).toHaveLength(1);
    expect(mediaRequests[0]).toContain(encodeURIComponent(videoSource));
    expect(mediaRequests[0]).not.toContain(encodeURIComponent(imageSource));
    expect(mediaRequests[0]).not.toContain(
      encodeURIComponent(cachedVideoSource),
    );
  });
});
