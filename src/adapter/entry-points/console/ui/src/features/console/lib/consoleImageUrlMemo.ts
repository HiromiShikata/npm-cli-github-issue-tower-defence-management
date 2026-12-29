import { createSliceYield } from './consoleSliceYield';
import { yieldToMainThread as defaultYieldToMainThread } from './yieldToMainThread';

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
const IMAGE_URL_MEMO_SLICE_BUDGET_MS = 16;
const IMAGE_URL_MEMO_HASH_SAMPLE_COUNT = 8;

const shardIndex = (markdown: string): number => {
  let hash = 5381 ^ markdown.length;
  const sampleCount = Math.min(
    IMAGE_URL_MEMO_HASH_SAMPLE_COUNT,
    markdown.length,
  );
  for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
    const characterIndex = Math.floor(
      (sampleIndex * (markdown.length - 1)) / Math.max(sampleCount - 1, 1),
    );
    hash = ((hash << 5) + hash + markdown.charCodeAt(characterIndex)) >>> 0;
  }
  return hash % IMAGE_URL_MEMO_SHARD_COUNT;
};

const isImageUrlMemoEntries = (value: unknown): value is ImageUrlMemoEntries =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(
    (urls) =>
      Array.isArray(urls) && urls.every((url) => typeof url === 'string'),
  );

const cacheShardKey = (index: number): string =>
  `${IMAGE_URL_MEMO_CACHE_KEY_PREFIX}${index}.json`;

export const createCacheImageUrlMemoStore = (
  options: {
    yieldToMainThread?: () => Promise<void>;
    now?: () => number;
  } = {},
): ImageUrlMemoStore => {
  const yieldToMainThread =
    options.yieldToMainThread ?? defaultYieldToMainThread;
  const createYieldIfSliceExhausted = (
    yieldNow: () => Promise<void>,
  ): (() => Promise<void>) =>
    createSliceYield({
      budgetMs: IMAGE_URL_MEMO_SLICE_BUDGET_MS,
      now: options.now ?? (() => performance.now()),
      yieldNow,
    });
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
    if (options.yieldToMainThread === undefined) {
      await defaultYieldToMainThread();
    }
    const cache = await caches.open(IMAGE_URL_MEMO_CACHE_NAME);
    let yieldIfSliceExhausted = createYieldIfSliceExhausted(
      defaultYieldToMainThread,
    );
    const nextShardEntries = new Map<number, ImageUrlMemoEntries>();
    for (const [markdown, urls] of Object.entries(entries)) {
      const shard = shardIndex(markdown);
      const shardEntries = nextShardEntries.get(shard) ?? {};
      shardEntries[markdown] = urls;
      nextShardEntries.set(shard, shardEntries);
      await yieldIfSliceExhausted();
    }

    const changedShards: number[] = [];
    yieldIfSliceExhausted = createYieldIfSliceExhausted(
      defaultYieldToMainThread,
    );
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
      await yieldIfSliceExhausted();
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
        const serializedEntries: string[] = [];
        for (const [markdown, urls] of Object.entries(shardEntries)) {
          const serializedEntry = JSON.stringify({ [markdown]: urls });
          serializedEntries.push(serializedEntry.slice(1, -1));
          await defaultYieldToMainThread();
        }
        await cache.put(
          cacheShardKey(shard),
          new Response(`{${serializedEntries.join(',')}}`, {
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
  yieldToMainThread?: () => Promise<void>;
  now?: () => number;
}): ImageUrlMemo => {
  const maxEntries = options.maxEntries ?? 50000;
  const entries = new Map<string, string[]>();
  let hydrated = false;
  let hydration: Promise<void> | null = null;
  let dirty = false;
  let persistence: Promise<void> | null = null;

  const markUsed = (markdown: string, urls: string[]): string[] => {
    entries.delete(markdown);
    entries.set(markdown, urls);
    return urls;
  };
  const trimEntries = (): void => {
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) return;
      entries.delete(oldest);
    }
  };
  const yieldIfSliceExhausted = createSliceYield({
    budgetMs: IMAGE_URL_MEMO_SLICE_BUDGET_MS,
    now: options.now ?? (() => performance.now()),
    yieldNow: options.yieldToMainThread ?? defaultYieldToMainThread,
  });
  const entriesObject = async (): Promise<ImageUrlMemoEntries> => {
    const result: ImageUrlMemoEntries = {};
    const entryIterator = entries.entries();
    let entry = entryIterator.next();
    while (!entry.done) {
      result[entry.value[0]] = entry.value[1];
      entry = entryIterator.next();
      if (!entry.done) await yieldIfSliceExhausted();
    }
    return result;
  };
  const hydrate = async (): Promise<void> => {
    if (hydrated) return;
    if (hydration !== null) return hydration;
    hydration = options.store
      .load()
      .then(async (stored) => {
        for (const [markdown, urls] of Object.entries(stored)) {
          entries.set(markdown, urls);
          await yieldIfSliceExhausted();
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
      const existing = entries.get(markdown);
      if (existing !== undefined) return markUsed(markdown, existing);
      const urls = options.extract(markdown);
      markUsed(markdown, urls);
      trimEntries();
      dirty = true;
      return urls;
    },
    persist: async (): Promise<void> => {
      if (hydration !== null) await hydrate();
      if (!dirty) return;
      if (persistence !== null) return persistence;
      persistence = (async (): Promise<void> => {
        while (dirty) {
          dirty = false;
          try {
            await options.store.save(await entriesObject());
            await yieldIfSliceExhausted();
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
