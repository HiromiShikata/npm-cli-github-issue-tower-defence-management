import {
  buildAttachmentMediaUrl,
  storedMediaCacheKeyOf,
} from './attachmentMedia';
import {
  prefetchAttachmentVideos,
  type ConsoleMediaFetch,
} from './consoleVideoPrefetch';
import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';

const itemUrl = 'https://github.com/example/repository/issues/42';
const source = 'https://github.com/user-attachments/assets/video';
const response = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    body: null,
    json: async () => body,
    blob: async () => new Blob(['video']),
  }) as unknown as Response;

describe('console video prefetch stored sources', () => {
  afterEach(() => resetAttachmentKindCacheForTests());

  it('fetches only video sources that are not already stored', async () => {
    const storedSource =
      'https://github.com/user-attachments/assets/stored-video';
    const imageSource = 'https://github.com/user-attachments/assets/image';
    const storedKey = storedMediaCacheKeyOf(
      buildAttachmentMediaUrl(storedSource, itemUrl),
    );
    const cache = {
      match: jest.fn(async (key: string) =>
        key === storedKey ? response(null) : undefined,
      ),
    };
    const previousCaches = (globalThis as { caches?: CacheStorage }).caches;
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: { open: jest.fn(async () => cache) },
    });
    const requested: string[] = [];
    const fetchUrl: ConsoleMediaFetch = jest.fn(async (url) => {
      requested.push(url);
      return url.startsWith('/api/attachment-kind')
        ? response({
            kind: url.includes(encodeURIComponent(imageSource))
              ? 'image'
              : 'video',
          })
        : response(null);
    });
    try {
      await prefetchAttachmentVideos(
        itemUrl,
        [storedSource, source, imageSource],
        fetchUrl,
      );
      expect(requested.filter((url) => url.startsWith('/api/media'))).toEqual([
        buildAttachmentMediaUrl(source, itemUrl),
      ]);
    } finally {
      if (previousCaches === undefined)
        delete (globalThis as { caches?: CacheStorage }).caches;
      else
        Object.defineProperty(globalThis, 'caches', {
          configurable: true,
          value: previousCaches,
        });
    }
  });
});
