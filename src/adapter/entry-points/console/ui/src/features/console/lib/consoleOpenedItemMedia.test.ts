import { buildAttachmentMediaUrl } from './attachmentMedia';
import { consoleItemDetailCacheKeys } from './consoleApi';
import * as consoleItemDetailMemory from './consoleItemDetailMemory';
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
  const OPENED_ITEM_STORAGE_KEY = 'console-opened-item-v1';

  beforeEach(() => {
    localStorage.clear();
    takeRetainedStoredVideo(videoProxyUrl);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('warns with the cause and resolves the detail without a result when the stored detail cannot be seeded', async () => {
    const cause = new Error('detail memory unavailable');
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    jest
      .spyOn(consoleItemDetailMemory, 'seedConsoleItemDetailMemory')
      .mockImplementation(() => {
        throw cause;
      });
    const [bodyKey, commentsKey] = consoleItemDetailCacheKeys(itemUrl, {
      isPr: false,
      loadsRelatedPullRequests: false,
    });
    const entries = new Map<string, string>([
      [bodyKey, JSON.stringify({ body: 'stored body' })],
      [commentsKey, JSON.stringify({ comments: [] })],
    ]);
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        open: async () => ({
          match: async (key: string) => {
            const stored = entries.get(key);
            return stored === undefined ? undefined : new Response(stored);
          },
        }),
      },
    });
    rememberOpenedItemAttachments({
      locationHash,
      itemUrl,
      attachmentUrls: [],
    });

    const copy = loadOpenedItemStoredCopy(locationHash);

    await expect(copy?.detail).resolves.toBeUndefined();
    expect(warn.mock.calls).toEqual([
      ['Failed to load the stored detail of the opened item:', cause],
    ]);
    Reflect.deleteProperty(globalThis, 'caches');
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

    const copy = loadOpenedItemStoredCopy(locationHash);
    await Promise.all([copy?.detail, copy?.media]);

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

  it('warns with the cause and does not throw when localStorage rejects a write', () => {
    const cases: readonly { name: string; thrown: unknown }[] = [
      { name: 'quota error', thrown: new Error('QuotaExceededError') },
      { name: 'non-error value', thrown: 'storage disabled' },
    ];
    const observed = cases.map(({ name, thrown }) => {
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw thrown;
      });
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      rememberOpenedItemAttachments({
        locationHash,
        itemUrl,
        attachmentUrls: [videoUrl],
      });
      const resolved = loadOpenedItemStoredCopy(locationHash);
      const outcome = { name, resolved, warnings: [...warn.mock.calls] };
      jest.restoreAllMocks();
      return outcome;
    });

    expect(observed).toEqual(
      cases.map(({ name, thrown }) => ({
        name,
        resolved: null,
        warnings: [['Failed to remember the opened item:', thrown]],
      })),
    );
  });

  it('treats unparseable or wrong-shape remembered values as absent', () => {
    const cases: readonly {
      name: string;
      raw: string;
      warnings: unknown[][];
    }[] = [
      {
        name: 'not JSON',
        raw: '{"locationHash":',
        warnings: [
          ['Failed to read the opened item:', expect.any(SyntaxError)],
        ],
      },
      { name: 'JSON null', raw: 'null', warnings: [] },
      { name: 'JSON number', raw: '42', warnings: [] },
      { name: 'JSON string', raw: '"text"', warnings: [] },
      { name: 'JSON array', raw: '[]', warnings: [] },
      {
        name: 'missing itemUrl',
        raw: JSON.stringify({ locationHash, attachmentUrls: [videoUrl] }),
        warnings: [],
      },
      {
        name: 'missing attachmentUrls',
        raw: JSON.stringify({ locationHash, itemUrl }),
        warnings: [],
      },
      {
        name: 'remembered for another location',
        raw: JSON.stringify({
          locationHash: '#/projects/acme/todo-by-human/item-2',
          itemUrl,
          attachmentUrls: [videoUrl],
        }),
        warnings: [],
      },
      {
        name: 'itemUrl is not a string',
        raw: JSON.stringify({
          locationHash,
          itemUrl: 1,
          attachmentUrls: [videoUrl],
        }),
        warnings: [],
      },
      {
        name: 'attachmentUrls is not an array',
        raw: JSON.stringify({
          locationHash,
          itemUrl,
          attachmentUrls: videoUrl,
        }),
        warnings: [],
      },
    ];
    const observed = cases.map(({ name, raw }) => {
      localStorage.setItem(OPENED_ITEM_STORAGE_KEY, raw);
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const resolved = loadOpenedItemStoredCopy(locationHash);
      const outcome = { name, resolved, warnings: [...warn.mock.calls] };
      jest.restoreAllMocks();
      return outcome;
    });

    expect(observed).toEqual(
      cases.map(({ name, warnings }) => ({
        name,
        resolved: null,
        warnings,
      })),
    );
  });

  it('warns with the cause and resolves without a result when caches.open rejects', async () => {
    const originalCaches = Object.getOwnPropertyDescriptor(
      globalThis,
      'caches',
    );
    const cases: readonly { name: string; cause: unknown }[] = [
      { name: 'Error', cause: new Error('cache storage unavailable') },
      { name: 'non-error value', cause: 'SecurityError' },
    ];
    const observed: {
      name: string;
      resolved: unknown;
      warnings: unknown[][];
    }[] = [];
    try {
      for (const { name, cause } of cases) {
        Object.defineProperty(globalThis, 'caches', {
          configurable: true,
          value: {
            open: async () => {
              throw cause;
            },
          },
        });
        rememberOpenedItemAttachments({
          locationHash,
          itemUrl,
          attachmentUrls: [videoUrl],
        });
        const warn = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const copy = loadOpenedItemStoredCopy(locationHash);
        await Promise.all([copy?.detail, copy?.media]);
        observed.push({
          name,
          resolved: undefined,
          warnings: warn.mock.calls.filter(
            ([message]) =>
              message === 'Failed to load the stored copy of the opened item:',
          ),
        });
        jest.restoreAllMocks();
      }
    } finally {
      if (originalCaches === undefined) {
        Reflect.deleteProperty(globalThis, 'caches');
      } else {
        Object.defineProperty(globalThis, 'caches', originalCaches);
      }
    }

    expect(observed).toEqual(
      cases.map(({ name, cause }) => ({
        name,
        resolved: undefined,
        warnings: [
          ['Failed to load the stored copy of the opened item:', cause],
        ],
      })),
    );
  });
});
