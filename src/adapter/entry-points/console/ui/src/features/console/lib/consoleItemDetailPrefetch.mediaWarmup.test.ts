import { MessageChannel, MessagePort } from 'node:worker_threads';
import {
  buildAttachmentMediaUrl,
  storedMediaCacheKeyOf,
} from './attachmentMedia';
import {
  readConsoleItemDetailMemory,
  seedConsoleItemDetailMemory,
} from './consoleItemDetailMemory';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  warmStoredPendingConsoleItemVideos,
} from './consoleItemDetailPrefetch';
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
const target = (url: string): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: url,
});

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

  it('pauses for a row without allowing row resume to clear an offline pause', async () => {
    let releaseBody!: () => void;
    const body = new Promise<string>((resolve) => {
      releaseBody = () => resolve('body');
    });
    const fetchedUrls: string[] = [];
    const prefetcher = createItemDetailPrefetcher({
      client: {
        fetchItemBody: async (url) => {
          fetchedUrls.push(url);
          return body;
        },
        fetchCrossReferences: async () => [],
        fetchComments: async () => [],
        fetchPrFiles: async () => [],
        fetchPrCommits: async () => [],
        fetchRelatedPrs: async () => [],
        fetchIssueState: async () => ({}) as never,
        fetchPullRequestStatus: async () => ({}) as never,
      },
      signatureStore: { load: () => ({}), save: jest.fn() },
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });
    prefetcher.pause('row');
    await prefetcher.enqueue([target('row-item')]);
    expect(fetchedUrls).toEqual([]);
    prefetcher.resume('row');
    await Promise.resolve();
    expect(fetchedUrls).toEqual(['row-item']);
    prefetcher.pause('offline');
    prefetcher.pause('row');
    prefetcher.resume('row');
    expect(fetchedUrls).toEqual(['row-item']);
    prefetcher.resumeAfterNetworkFailure();
    releaseBody();
    await prefetcher.enqueue([]);
    expect(fetchedUrls).toEqual(['row-item']);
  });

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
