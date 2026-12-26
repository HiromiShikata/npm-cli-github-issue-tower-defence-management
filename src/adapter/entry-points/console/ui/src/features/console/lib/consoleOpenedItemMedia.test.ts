import { buildAttachmentMediaUrl } from './attachmentMedia';
import { consoleItemDetailCacheKeys } from './consoleApi';
import { readConsoleItemDetailMemory } from './consoleItemDetailMemory';
import {
  loadOpenedItemStoredCopy,
  rememberOpenedItemAttachments,
} from './consoleOpenedItemMedia';
import {
  lookupRetainedStoredVideo,
  takeRetainedStoredVideo,
} from './consoleVideoPrefetch';

describe('opened item attachment storage', () => {
  const locationHash = '#/projects/acme/todo-by-human/item-1';
  const itemUrl = 'https://github.com/acme/repository/issues/1';
  const videoUrl = 'https://github.com/user-attachments/assets/video-1';
  const imageUrl = 'https://github.com/user-attachments/assets/image-1';
  const videoProxyUrl = buildAttachmentMediaUrl(videoUrl, itemUrl);

  beforeEach(() => {
    localStorage.clear();
    takeRetainedStoredVideo(videoProxyUrl);
  });

  it('returns null synchronously when the location has no remembered attachments', () => {
    expect(loadOpenedItemStoredCopy(locationHash)).toBeNull();
  });

  it('restores item detail and retains only stored videos from device storage', async () => {
    expect(readConsoleItemDetailMemory(itemUrl)).toBeUndefined();
    const storedEntries = new Map<string, unknown>();
    const storedCache = {
      match: async (key: string) => storedEntries.get(key),
      put: async (key: string, value: unknown) => {
        storedEntries.set(key, value);
      },
    };
    const cacheStorage = {
      open: async () => storedCache,
    };
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: cacheStorage,
    });
    const [bodyKey, commentsKey] = consoleItemDetailCacheKeys(itemUrl, {
      isPr: false,
      loadsRelatedPullRequests: false,
    });
    await storedCache.put(
      bodyKey,
      new Response(JSON.stringify({ body: 'stored body' })),
    );
    await storedCache.put(
      commentsKey,
      new Response(
        JSON.stringify({
          comments: [
            {
              id: 1,
              author: 'stored-author',
              body: 'stored comment',
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          ],
        }),
      ),
    );
    const videoCacheKey = `/api/media?url=${encodeURIComponent(videoUrl)}&repo=acme%2Frepository`;
    const imageCacheKey = `/api/media?url=${encodeURIComponent(imageUrl)}&repo=acme%2Frepository`;
    await storedCache.put(videoCacheKey, {
      headers: { get: () => 'video/mp4' },
    });
    await storedCache.put(imageCacheKey, {
      headers: { get: () => 'image/png' },
    });
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    rememberOpenedItemAttachments({
      locationHash,
      itemUrl,
      attachmentUrls: [videoUrl, imageUrl],
    });

    await loadOpenedItemStoredCopy(locationHash);

    expect(readConsoleItemDetailMemory(itemUrl)).toEqual({
      body: 'stored body',
      comments: [
        {
          id: 1,
          author: 'stored-author',
          body: 'stored comment',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    expect(lookupRetainedStoredVideo(videoProxyUrl)).toBeInstanceOf(
      HTMLVideoElement,
    );
    expect(
      lookupRetainedStoredVideo(buildAttachmentMediaUrl(imageUrl, itemUrl)),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/attachment-kind'),
    );
  });
});
