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
const IMAGE_URL_MEMO_CACHE_KEY =
  'https://tdpm.invalid/console-image-url-memo-v1.json';

const contentSignature = (markdown: string): string => {
  let hash = 5381;
  for (let index = 0; index < markdown.length; index += 1) {
    hash = ((hash << 5) + hash + markdown.charCodeAt(index)) >>> 0;
  }
  return `${markdown.length}:${hash.toString(36)}`;
};

const defaultStore: ImageUrlMemoStore = {
  load: async (): Promise<ImageUrlMemoEntries> => {
    if (typeof caches === 'undefined') return {};
    const cache = await caches.open(IMAGE_URL_MEMO_CACHE_NAME);
    const response = await cache.match(IMAGE_URL_MEMO_CACHE_KEY);
    if (response === undefined) return {};
    const value: unknown = await response.json();
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(value).filter(
        ([, urls]) =>
          Array.isArray(urls) && urls.every((url) => typeof url === 'string'),
      ),
    ) as ImageUrlMemoEntries;
  },
  save: async (entries): Promise<void> => {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(IMAGE_URL_MEMO_CACHE_NAME);
    await cache.put(
      IMAGE_URL_MEMO_CACHE_KEY,
      new Response(JSON.stringify(entries), {
        headers: { 'content-type': 'application/json' },
      }),
    );
  },
};

export const createImageUrlMemo = (options: {
  extract: (markdown: string) => string[];
  store: ImageUrlMemoStore;
  maxEntries?: number;
}): ImageUrlMemo => {
  const maxEntries = options.maxEntries ?? 50000;
  const entries = new Map<string, string[]>();
  let hydrated = false;
  let hydration: Promise<void> | null = null;
  let dirty = false;
  let persistence: Promise<void> | null = null;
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
      const signature = contentSignature(markdown);
      const existing = entries.get(signature);
      if (existing !== undefined) {
        const urls = markUsed(signature, existing);
        dirty = true;
        return urls;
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
