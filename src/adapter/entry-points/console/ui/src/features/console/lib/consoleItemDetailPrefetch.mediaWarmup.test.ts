import { MessageChannel, MessagePort } from 'node:worker_threads';
import {
  buildAttachmentMediaUrl,
  storedMediaCacheKeyOf,
} from './attachmentMedia';
import { consoleItemDetailCacheKeys } from './consoleApi';
import {
  readConsoleItemDetailMemory,
  seedConsoleItemDetailMemory,
} from './consoleItemDetailMemory';
import { warmStoredPendingConsoleItemVideos } from './consoleItemDetailPrefetch';
import { sharedConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import {
  lookupRetainedStoredVideo,
  takeRetainedStoredVideo,
} from './consoleVideoPrefetch';

Object.assign(globalThis, { MessagePort, MessageChannel });
const { Response: TestResponse } = require('undici') as typeof import('undici');

const videoSource = (name: string): string =>
  `https://github.com/user-attachments/assets/${name}`;
const itemUrl = (number: number): string =>
  `https://github.com/example/repository/issues/${number}`;
describe('console item detail media warm-up', () => {
  const retainedUrls: string[] = [];
  const cacheEntries = new Map<string, Response>();

  beforeEach(() => {
    Object.assign(globalThis, {
      caches: {
        open: jest.fn(async () => ({
          match: jest.fn(async (key: string | Request) =>
            cacheEntries.get(typeof key === 'string' ? key : key.url),
          ),
          put: jest.fn(),
        })),
      },
    });
    jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    cacheEntries.clear();
  });

  afterEach(() => {
    retainedUrls.forEach((url) => {
      takeRetainedStoredVideo(url);
    });
    retainedUrls.length = 0;
    jest.restoreAllMocks();
  });

  const storeVideo = (source: string, currentItemUrl: string): string => {
    const proxyUrl = buildAttachmentMediaUrl(source, currentItemUrl);
    const cacheKey = storedMediaCacheKeyOf(proxyUrl);
    if (cacheKey === null) throw new Error('missing media cache key');
    cacheEntries.set(
      cacheKey,
      new TestResponse('video', {
        headers: { 'content-type': 'video/mp4' },
      }) as unknown as Response,
    );
    return proxyUrl;
  };

  it('warms pending items in order and retains only stored video attachments', async () => {
    const pendingUrl = itemUrl(1);
    const otherUrl = itemUrl(2);
    const pendingVideo = videoSource('pending-video');
    const otherVideo = videoSource('other-video');
    const storedImage = videoSource('stored-image');
    seedConsoleItemDetailMemory(pendingUrl, pendingVideo, []);
    seedConsoleItemDetailMemory(otherUrl, `${otherVideo}\n${storedImage}`, []);
    const pendingProxyUrl = storeVideo(pendingVideo, pendingUrl);
    const otherProxyUrl = storeVideo(otherVideo, otherUrl);
    const imageProxyUrl = buildAttachmentMediaUrl(storedImage, otherUrl);
    const imageCacheKey = storedMediaCacheKeyOf(imageProxyUrl);
    if (imageCacheKey === null) throw new Error('missing image cache key');
    cacheEntries.set(
      imageCacheKey,
      new TestResponse('image', {
        headers: { 'content-type': 'image/png' },
      }) as unknown as Response,
    );
    retainedUrls.push(pendingProxyUrl, otherProxyUrl);

    await warmStoredPendingConsoleItemVideos([pendingUrl, otherUrl]);

    expect(lookupRetainedStoredVideo(pendingProxyUrl)).not.toBeNull();
    expect(lookupRetainedStoredVideo(otherProxyUrl)).not.toBeNull();
    expect(lookupRetainedStoredVideo(imageProxyUrl)).toBeNull();
    expect(readConsoleItemDetailMemory(pendingUrl)?.body).toBe(pendingVideo);
  });

  it('seeds the detail memory from the stored body and comment copies', async () => {
    const storedItemUrl = itemUrl(5);
    const storedVideo = videoSource('stored-copy-video');
    const [bodyKey, commentsKey] = consoleItemDetailCacheKeys(storedItemUrl, {
      isPr: false,
      loadsRelatedPullRequests: false,
    });
    cacheEntries.set(
      bodyKey,
      new TestResponse(
        JSON.stringify({ body: storedVideo }),
      ) as unknown as Response,
    );
    cacheEntries.set(
      commentsKey,
      new TestResponse(JSON.stringify({ comments: [] })) as unknown as Response,
    );
    const proxyUrl = storeVideo(storedVideo, storedItemUrl);
    retainedUrls.push(proxyUrl);

    await warmStoredPendingConsoleItemVideos([storedItemUrl]);

    expect(readConsoleItemDetailMemory(storedItemUrl)?.body).toBe(storedVideo);
    expect(lookupRetainedStoredVideo(proxyUrl)).not.toBeNull();
  });

  it('waits for foreground media before retaining stored videos', async () => {
    const storedItemUrl = itemUrl(6);
    const storedVideo = videoSource('foreground-media-video');
    seedConsoleItemDetailMemory(storedItemUrl, storedVideo, []);
    const proxyUrl = storeVideo(storedVideo, storedItemUrl);
    retainedUrls.push(proxyUrl);
    const videoCacheKey = storedMediaCacheKeyOf(proxyUrl);
    if (videoCacheKey === null) throw new Error('missing video cache key');
    let resolveVideoCacheRead!: () => void;
    const videoCacheRead = new Promise<void>((resolve) => {
      resolveVideoCacheRead = resolve;
    });
    const originalOpen = globalThis.caches.open;
    globalThis.caches.open = jest.fn(async () => ({
      match: jest.fn(async (key: string | Request) => {
        if ((typeof key === 'string' ? key : key.url) === videoCacheKey) {
          resolveVideoCacheRead();
        }
        return cacheEntries.get(typeof key === 'string' ? key : key.url);
      }),
      put: jest.fn(),
    })) as unknown as typeof globalThis.caches.open;
    const releaseForegroundMedia =
      sharedConsoleRequestPriorityGate.beginForegroundMedia();

    const warmup = warmStoredPendingConsoleItemVideos([storedItemUrl]);
    await videoCacheRead;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(lookupRetainedStoredVideo(proxyUrl)).toBeNull();
    releaseForegroundMedia();
    await warmup;
    globalThis.caches.open = originalOpen;

    expect(lookupRetainedStoredVideo(proxyUrl)).not.toBeNull();
  });

  it('stops an older warm pass when a newer pass starts', async () => {
    const firstItemUrl = itemUrl(3);
    const secondItemUrl = itemUrl(4);
    const firstVideo = videoSource('first-running-video');
    const secondVideo = videoSource('second-running-video');
    seedConsoleItemDetailMemory(firstItemUrl, firstVideo, []);
    seedConsoleItemDetailMemory(secondItemUrl, secondVideo, []);
    const firstProxyUrl = storeVideo(firstVideo, firstItemUrl);
    const secondProxyUrl = storeVideo(secondVideo, secondItemUrl);
    retainedUrls.push(firstProxyUrl, secondProxyUrl);
    const firstCacheKey = storedMediaCacheKeyOf(firstProxyUrl);
    let releaseFirstLookup!: () => void;
    const firstLookup = new Promise<void>((resolve) => {
      releaseFirstLookup = resolve;
    });
    const originalOpen = globalThis.caches.open;
    globalThis.caches.open = jest.fn(async () => ({
      match: jest.fn(async (key: string | Request) => {
        if ((typeof key === 'string' ? key : key.url) === firstCacheKey) {
          await firstLookup;
        }
        return cacheEntries.get(typeof key === 'string' ? key : key.url);
      }),
      put: jest.fn(),
    })) as unknown as typeof globalThis.caches.open;

    const olderPass = warmStoredPendingConsoleItemVideos([firstItemUrl]);
    await Promise.resolve();
    await warmStoredPendingConsoleItemVideos([secondItemUrl]);
    releaseFirstLookup();
    await olderPass;

    expect(lookupRetainedStoredVideo(secondProxyUrl)).not.toBeNull();
    expect(lookupRetainedStoredVideo(firstProxyUrl)).toBeNull();
    globalThis.caches.open = originalOpen;
  });
});
