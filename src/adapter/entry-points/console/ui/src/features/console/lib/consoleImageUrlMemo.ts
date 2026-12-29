export type ImageUrlMemoEntries = Record<string, string[]>;

export type ImageUrlMemoStore = {
  load: () => Promise<ImageUrlMemoEntries>;
  save: (entries: ImageUrlMemoEntries) => Promise<void>;
};

export type ImageUrlMemo = {
  hydrate: () => Promise<void>;
  imageUrls: (markdown: string) => string[];
  persist: () => Promise<void>;
};

const IMAGE_URL_MEMO_CACHE_NAME = 'console-image-url-memo-v1';
const IMAGE_URL_MEMO_CACHE_KEY_PREFIX =
  'https://tdpm.invalid/console-image-url-memo-v1-shard-';
const IMAGE_URL_MEMO_SHARD_COUNT = 64;
const RECENT_CONTENT_SIGNATURE_LIMIT = 200;

const contentSignature = (markdown: string): string => {
  let hash = 5381;
  for (let index = 0; index < markdown.length; index += 1) {
    hash = ((hash << 5) + hash + markdown.charCodeAt(index)) >>> 0;
  }
  return `v1:${markdown.length}:${hash.toString(36)}`;
};

const isImageUrlMemoEntries = (value: unknown): value is ImageUrlMemoEntries =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(
    (urls) =>
      Array.isArray(urls) && urls.every((url) => typeof url === 'string'),
  );

const shardIndex = (signature: string): number =>
  signature.length % IMAGE_URL_MEMO_SHARD_COUNT;

const cacheShardKey = (index: number): string =>
  `${IMAGE_URL_MEMO_CACHE_KEY_PREFIX}${index}.json`;

export const createCacheImageUrlMemoStore = (
  options: {
    yieldToMainThread?: () => Promise<void>;
  } = {},
): ImageUrlMemoStore => {
  const yieldToMainThread = options.yieldToMainThread ?? (async () => {});
  const loadedShardEntries = new Map<number, ImageUrlMemoEntries>();
  let hasLoaded = false;

  const load = async (): Promise<ImageUrlMemoEntries> => {
    if (typeof caches === 'undefined') return {};
    const cache = await caches.open(IMAGE_URL_MEMO_CACHE_NAME);
    const keys = await cache.keys();
    const entries: ImageUrlMemoEntries = {};
    loadedShardEntries.clear();
    for (const key of keys) {
      const keyUrl = typeof key === 'string' ? key : key.url;
      if (!keyUrl.startsWith(IMAGE_URL_MEMO_CACHE_KEY_PREFIX)) continue;
      const match = keyUrl.match(/shard-(\d+)\.json$/);
      if (match === null) continue;
      const shard = Number(match[1]);
      const response = await cache.match(key);
      if (response === undefined) continue;
      const value: unknown = await response.json();
      if (!isImageUrlMemoEntries(value)) continue;
      loadedShardEntries.set(shard, value);
      Object.assign(entries, value);
    }
    hasLoaded = true;
    return entries;
  };

  const save = async (entries: ImageUrlMemoEntries): Promise<void> => {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(IMAGE_URL_MEMO_CACHE_NAME);
    const nextShardEntries = new Map<number, ImageUrlMemoEntries>();
    for (const [signature, urls] of Object.entries(entries)) {
      const shard = shardIndex(signature);
      const shardEntries = nextShardEntries.get(shard) ?? {};
      shardEntries[signature] = urls;
      nextShardEntries.set(shard, shardEntries);
    }

    const changedShards: number[] = [];
    for (let shard = 0; shard < IMAGE_URL_MEMO_SHARD_COUNT; shard += 1) {
      const previous = loadedShardEntries.get(shard) ?? {};
      const next = nextShardEntries.get(shard) ?? {};
      const previousKeys = Object.keys(previous);
      const nextKeys = Object.keys(next);
      if (
        previousKeys.length !== nextKeys.length ||
        nextKeys.some((key) => !Object.hasOwn(previous, key))
      ) {
        changedShards.push(shard);
      }
    }
    if (!hasLoaded && loadedShardEntries.size === 0) {
      for (const shard of nextShardEntries.keys()) {
        if (!changedShards.includes(shard)) changedShards.push(shard);
      }
    }

    for (let index = 0; index < changedShards.length; index += 1) {
      const shard = changedShards[index];
      const shardEntries = nextShardEntries.get(shard);
      if (shardEntries === undefined) {
        await cache.delete(cacheShardKey(shard));
      } else {
        await cache.put(
          cacheShardKey(shard),
          new Response(JSON.stringify(shardEntries), {
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      loadedShardEntries.delete(shard);
      if (shardEntries !== undefined)
        loadedShardEntries.set(shard, shardEntries);
      if (index < changedShards.length - 1) await yieldToMainThread();
    }
    hasLoaded = true;
  };

  return { load, save };
};

const defaultStore = createCacheImageUrlMemoStore();

export const createImageUrlMemo = (options: {
  extract: (markdown: string) => string[];
  store: ImageUrlMemoStore;
  maxEntries?: number;
}): ImageUrlMemo => {
  const maxEntries = options.maxEntries ?? 50000;
  const entries = new Map<string, string[]>();
  const recentSignatures = new Map<string, string>();
  let hydrated = false;
  let hydration: Promise<void> | null = null;
  let dirty = false;
  let persistence: Promise<void> | null = null;
  let hasLegacyEntries = false;

  const rememberRecentSignature = (
    markdown: string,
    signature: string,
  ): void => {
    recentSignatures.delete(markdown);
    recentSignatures.set(markdown, signature);
    while (recentSignatures.size > RECENT_CONTENT_SIGNATURE_LIMIT) {
      const oldest = recentSignatures.keys().next().value;
      if (oldest === undefined) return;
      recentSignatures.delete(oldest);
    }
  };
  const markUsed = (signature: string, urls: string[]): string[] => {
    entries.delete(signature);
    entries.set(signature, urls);
    return urls;
  };
  const trimEntries = (): void => {
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) return;
      entries.delete(oldest);
    }
  };
  const entriesObject = (): ImageUrlMemoEntries =>
    Object.fromEntries(entries.entries());
  const hydrate = async (): Promise<void> => {
    if (hydrated) return;
    if (hydration !== null) return hydration;
    hydration = options.store
      .load()
      .then((stored) => {
        for (const [signature, urls] of Object.entries(stored)) {
          entries.set(signature, urls);
          if (
            !/^v1:\d+:[0-9a-z]+$/.test(signature) &&
            !/^\d+:[0-9a-z]+$/.test(signature)
          ) {
            hasLegacyEntries = true;
          }
        }
        hydrated = true;
      })
      .catch((cause: unknown) => {
        console.warn('Failed to load the console image URL memo:', cause);
        hydrated = true;
      });
    await hydration;
  };
  return {
    hydrate,
    imageUrls: (markdown): string[] => {
      const recentSignature = recentSignatures.get(markdown);
      const signature = recentSignature ?? contentSignature(markdown);
      if (recentSignature === undefined)
        rememberRecentSignature(markdown, signature);
      const existing = entries.get(signature);
      if (existing !== undefined) return markUsed(signature, existing);
      if (hasLegacyEntries) {
        for (const [storedSignature, storedUrls] of entries) {
          if (storedSignature.endsWith(`:${markdown}`)) {
            rememberRecentSignature(markdown, storedSignature);
            return markUsed(storedSignature, storedUrls);
          }
        }
      }
      const urls = options.extract(markdown);
      markUsed(signature, urls);
      trimEntries();
      dirty = true;
      return urls;
    },
    persist: async (): Promise<void> => {
      if (!dirty) return;
      if (persistence !== null) return persistence;
      persistence = (async (): Promise<void> => {
        while (dirty) {
          dirty = false;
          try {
            await options.store.save(entriesObject());
          } catch (cause: unknown) {
            dirty = true;
            console.warn('Failed to save the console image URL memo:', cause);
            return;
          }
        }
      })().finally(() => {
        persistence = null;
      });
      await persistence;
    },
  };
};

export const createDefaultImageUrlMemo = (
  extract: (markdown: string) => string[],
): ImageUrlMemo => createImageUrlMemo({ extract, store: defaultStore });
