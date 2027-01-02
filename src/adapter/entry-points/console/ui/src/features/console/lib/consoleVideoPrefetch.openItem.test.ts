import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';
import { createImagePrefetcher } from './consoleImagePrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import {
  type ConsoleMediaFetch,
  prefetchAttachmentVideos,
} from './consoleVideoPrefetch';

const openItemUrl = 'https://github.com/owner/repo/issues/1';
const otherItemUrl = 'https://github.com/owner/repo/issues/2';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';
const openImageSource = 'https://github.com/user-attachments/assets/open-image';
const otherImageSource =
  'https://github.com/user-attachments/assets/other-image';
const imageNetworkRetryBaseMs = 1000;

const flushMicrotasks = async (): Promise<void> => {
  for (let step = 0; step < 50; step += 1) await Promise.resolve();
};

const fakeJsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    body: null,
    json: async () => body,
  }) as unknown as Response;

type OpenItemImageContract = {
  setOpenItemUrl?: (itemUrl: string | null) => void;
  mayStartVideoPrefetch?: (itemUrl: string) => boolean;
  whenVideoPrefetchMayStart?: (itemUrl: string) => Promise<void>;
};

const videoDependenciesFor = (
  images: ReturnType<typeof createImagePrefetcher>,
  itemUrl: string,
) => {
  const contract = images as unknown as OpenItemImageContract;
  return {
    whenImagesIdle: () =>
      contract.whenVideoPrefetchMayStart?.(itemUrl) ?? images.whenIdle(),
    isImagesIdle: () =>
      contract.mayStartVideoPrefetch?.(itemUrl) ?? images.isIdle(),
  };
};

const attachmentKindFetch = (
  mediaRequests: string[],
  mediaResponse: Response = fakeJsonResponse(null),
): ConsoleMediaFetch =>
  jest.fn(async (url: string) => {
    if (url.startsWith('/api/attachment-kind')) {
      return fakeJsonResponse({ kind: 'video' });
    }
    mediaRequests.push(url);
    return mediaResponse;
  });

describe('prefetchAttachmentVideos and the open item image gate', () => {
  afterEach(() => {
    resetAttachmentKindCacheForTests();
    jest.restoreAllMocks();
  });

  it('starts the open item video after its image while another item image remains', async () => {
    const releases: Record<string, () => void> = {};
    const images = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}|${src}`,
      fetchImage: (proxyUrl) =>
        new Promise<void>((resolve) => {
          releases[proxyUrl] = resolve;
        }),
    });
    const contract = images as unknown as OpenItemImageContract;
    contract.setOpenItemUrl?.(openItemUrl);
    images.enqueue(openItemUrl, [`![open](${openImageSource})`]);
    images.enqueue(otherItemUrl, [`![other](${otherImageSource})`]);
    const openImageProxyUrl = `${openItemUrl}|${openImageSource}`;
    const mediaRequests: string[] = [];
    const prefetchPromise = prefetchAttachmentVideos(
      openItemUrl,
      [videoSource],
      attachmentKindFetch(mediaRequests),
      createConsoleRequestPriorityGate({ backgroundLimit: 1 }),
      videoDependenciesFor(images, openItemUrl),
    );

    await flushMicrotasks();
    releases[openImageProxyUrl]();
    await flushMicrotasks();

    expect(images.isIdle()).toBe(false);
    expect(mediaRequests).toHaveLength(1);
    await prefetchPromise;
  });

  it('starts a waiting video when its task becomes the open item', async () => {
    const releaseOtherImage = jest.fn();
    const images = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}|${src}`,
      fetchImage: () =>
        new Promise<void>((resolve) => {
          releaseOtherImage.mockImplementationOnce(resolve);
        }),
    });
    images.enqueue(otherItemUrl, [`![other](${otherImageSource})`]);
    const mediaRequests: string[] = [];
    const prefetchPromise = prefetchAttachmentVideos(
      openItemUrl,
      [videoSource],
      attachmentKindFetch(mediaRequests),
      createConsoleRequestPriorityGate({ backgroundLimit: 1 }),
      videoDependenciesFor(images, openItemUrl),
    );

    await flushMicrotasks();
    expect(mediaRequests).toHaveLength(0);

    (images as unknown as OpenItemImageContract).setOpenItemUrl?.(openItemUrl);
    await flushMicrotasks();

    expect(mediaRequests).toHaveLength(1);
    releaseOtherImage();
    await prefetchPromise;
  });

  it('does not start a non-open item video while any image remains', async () => {
    const images = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}|${src}`,
      fetchImage: () => new Promise<void>(() => {}),
    });
    images.enqueue(otherItemUrl, [`![other](${otherImageSource})`]);
    const mediaRequests: string[] = [];
    const prefetchPromise = prefetchAttachmentVideos(
      openItemUrl,
      [videoSource],
      attachmentKindFetch(mediaRequests),
      createConsoleRequestPriorityGate({ backgroundLimit: 1 }),
      videoDependenciesFor(images, openItemUrl),
    );

    await flushMicrotasks();

    expect(mediaRequests).toHaveLength(0);
    expect(images.isIdle()).toBe(false);
    void prefetchPromise;
  });

  it('keeps an open item video gated by a shared in-flight image', async () => {
    let releaseImage: (() => void) | undefined;
    const images = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src) => src,
      fetchImage: () =>
        new Promise<void>((resolve) => {
          releaseImage = resolve;
        }),
    });
    const contract = images as unknown as Required<OpenItemImageContract>;
    contract.setOpenItemUrl(openItemUrl);
    images.enqueue(otherItemUrl, [`![image](${openImageSource})`]);
    await flushMicrotasks();
    images.enqueue(openItemUrl, [`![image](${openImageSource})`]);

    expect(contract.mayStartVideoPrefetch(openItemUrl)).toBe(false);

    releaseImage?.();
    await flushMicrotasks();
    expect(contract.mayStartVideoPrefetch(openItemUrl)).toBe(true);
  });

  it('keeps an open item video gated while its image waits for network retry', async () => {
    const originalFetch = global.fetch;
    jest.useFakeTimers();
    try {
      jest.resetModules();
      const { sharedConsoleImagePrefetcher } =
        require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
      const contract =
        sharedConsoleImagePrefetcher as unknown as Required<OpenItemImageContract>;
      const fetchMock = jest
        .fn()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce({ ok: true, blob: async () => new Blob() });
      global.fetch = fetchMock;
      jest.spyOn(console, 'warn').mockImplementation(() => {});

      contract.setOpenItemUrl(openItemUrl);
      sharedConsoleImagePrefetcher.enqueue(openItemUrl, [
        `![image](${openImageSource})`,
      ]);

      await jest.advanceTimersByTimeAsync(0);
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(contract.mayStartVideoPrefetch(openItemUrl)).toBe(false);

      await jest.advanceTimersByTimeAsync(imageNetworkRetryBaseMs);
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(contract.mayStartVideoPrefetch(openItemUrl)).toBe(true);
      await expect(
        sharedConsoleImagePrefetcher.whenIdle(),
      ).resolves.toBeUndefined();
      expect(sharedConsoleImagePrefetcher.pendingCount()).toBe(0);
    } finally {
      global.fetch = originalFetch;
      jest.useRealTimers();
    }
  });

  it('keeps a running video download after moving away, then waits for images after interruption', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const imageReleases: Array<() => void> = [];
    const images = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}|${src}`,
      fetchImage: () =>
        new Promise<void>((resolve) => imageReleases.push(resolve)),
    });
    images.enqueue(openItemUrl, [`![open](${openImageSource})`]);
    const mediaRequests: string[] = [];
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (_url, signal, headers) => {
        const resumed = headers?.Range !== undefined;
        let readCount = 0;
        if (headers?.Range !== undefined) mediaRequests.push(headers.Range);
        else mediaRequests.push('initial');
        return {
          ok: true,
          status: headers?.Range === undefined ? 200 : 206,
          headers: {
            get: (name: string): string | null => {
              if (name === 'content-type') return 'video/mp4';
              if (name === 'content-length') return '2';
              if (name === 'content-range')
                return resumed ? 'bytes 1-1/2' : 'bytes 0-1/2';
              return null;
            },
          },
          body: {
            getReader: () => ({
              read: async () => {
                if (signal?.aborted) {
                  throw new DOMException('Aborted', 'AbortError');
                }
                readCount += 1;
                if (!resumed && readCount === 1) {
                  return { done: false, value: new Uint8Array([1]) };
                }
                if (resumed && readCount === 1) {
                  return { done: false, value: new Uint8Array([2]) };
                }
                if (resumed && readCount === 2) {
                  return { done: true, value: undefined };
                }
                await new Promise<void>((_resolve, reject) => {
                  signal?.addEventListener('abort', () =>
                    reject(new DOMException('Aborted', 'AbortError')),
                  );
                });
                return { done: false, value: new Uint8Array([2]) };
              },
            }),
          },
        } as unknown as Response;
      },
    );
    const prefetchPromise = prefetchAttachmentVideos(
      openItemUrl,
      [videoSource],
      async (url, signal, headers) =>
        url.startsWith('/api/attachment-kind')
          ? fakeJsonResponse({ kind: 'video' })
          : fetchUrl(url, signal, headers),
      gate,
      videoDependenciesFor(images, openItemUrl),
    );

    await flushMicrotasks();
    imageReleases[0]();
    await flushMicrotasks();
    (images as unknown as OpenItemImageContract).setOpenItemUrl?.(otherItemUrl);
    expect(mediaRequests).toEqual(['initial']);

    images.enqueue(otherItemUrl, [`![other](${otherImageSource})`]);
    gate.beginForegroundMedia()();
    await flushMicrotasks();
    expect(mediaRequests).toEqual(['initial']);

    imageReleases.at(-1)?.();
    await prefetchPromise;
    expect(mediaRequests).toEqual(['initial', 'bytes=1-']);
  });
});
