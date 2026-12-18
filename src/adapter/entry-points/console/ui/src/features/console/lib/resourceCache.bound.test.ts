import {
  RESOURCE_CACHE_MAX_ENTRIES,
  ResourceCache,
} from './resourceCache';

describe('ResourceCache entry bound', () => {
  it('retains no more than the maximum number of seeded entries', () => {
    const fetcher = jest.fn(async (url: string) => `value:${url}`);
    const cache = new ResourceCache<string>(fetcher);
    const keys = Array.from(
      { length: RESOURCE_CACHE_MAX_ENTRIES + 50 },
      (_, index) => `key-${index}`,
    );

    for (const key of keys) {
      cache.seed(key, `value:${key}`);
    }

    const retainedCount = keys.filter((key) => cache.has(key)).length;
    expect(retainedCount).toBeLessThanOrEqual(RESOURCE_CACHE_MAX_ENTRIES);
  });

  it('retains the most recently seeded entry and evicts the first entry', () => {
    const fetcher = jest.fn(async (url: string) => `value:${url}`);
    const cache = new ResourceCache<string>(fetcher);
    const keys = Array.from(
      { length: RESOURCE_CACHE_MAX_ENTRIES + 50 },
      (_, index) => `key-${index}`,
    );

    for (const key of keys) {
      cache.seed(key, `value:${key}`);
    }

    expect(cache.has(keys.at(-1) as string)).toBe(true);
    expect(cache.has(keys[0])).toBe(false);
  });

  it('refreshes recency when loading a cached entry before overflow', async () => {
    const fetcher = jest.fn(async (url: string) => `value:${url}`);
    const cache = new ResourceCache<string>(fetcher);
    const keys = Array.from(
      { length: RESOURCE_CACHE_MAX_ENTRIES },
      (_, index) => `key-${index}`,
    );

    for (const key of keys) {
      cache.seed(key, `value:${key}`);
    }
    await expect(cache.load(keys[0], 'url-for-key-0')).resolves.toBe(
      'value:key-0',
    );
    cache.seed('new-key', 'value:new-key');

    expect(cache.has(keys[0])).toBe(true);
    expect(cache.has(keys[1])).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('fetches an entry again after the bound evicts it', async () => {
    const fetcher = jest.fn(async (url: string) => `value:${url}`);
    const cache = new ResourceCache<string>(fetcher);
    const keys = Array.from(
      { length: RESOURCE_CACHE_MAX_ENTRIES + 50 },
      (_, index) => `key-${index}`,
    );

    for (const key of keys) {
      cache.seed(key, `value:${key}`);
    }

    await expect(cache.load(keys[0], 'url-for-key-0')).resolves.toBe(
      'value:url-for-key-0',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('url-for-key-0');
  });

  it('does not exceed the maximum for each overflow size', () => {
    const overflowCases = [1, 10, 200];

    for (const overflow of overflowCases) {
      const fetcher = jest.fn(async (url: string) => `value:${url}`);
      const cache = new ResourceCache<string>(fetcher);
      const keys = Array.from(
        { length: RESOURCE_CACHE_MAX_ENTRIES + overflow },
        (_, index) => `key-${index}`,
      );

      for (const key of keys) {
        cache.seed(key, `value:${key}`);
      }

      const retainedCount = keys.filter((key) => cache.has(key)).length;
      expect(retainedCount).toBeLessThanOrEqual(RESOURCE_CACHE_MAX_ENTRIES);
    }
  });
});
