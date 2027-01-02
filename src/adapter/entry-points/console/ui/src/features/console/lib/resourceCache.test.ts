import { ResourceCache, runWithConcurrency } from './resourceCache';

describe('ResourceCache', () => {
  it('fetches once and caches the result', async () => {
    const fetcher = jest.fn(async (url: string) => `value:${url}`);
    const cache = new ResourceCache(fetcher);
    expect(await cache.load('k', 'u')).toBe('value:u');
    expect(await cache.load('k', 'u')).toBe('value:u');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.peek('k')).toBe('value:u');
  });

  it('de-duplicates concurrent in-flight requests', async () => {
    let resolveFetch: (value: string) => void = () => {};
    const fetcher = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const cache = new ResourceCache(fetcher);
    const first = cache.load('k', 'u');
    const second = cache.load('k', 'u');
    resolveFetch('shared');
    expect(await first).toBe('shared');
    expect(await second).toBe('shared');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('passes the abort signal to a new fetch and does not cache an aborted load', async () => {
    const controller = new AbortController();
    const fetcher = jest
      .fn<Promise<string>, [string, AbortSignal | undefined]>()
      .mockRejectedValueOnce(
        Object.assign(new Error('aborted'), { name: 'AbortError' }),
      )
      .mockResolvedValueOnce('retried');
    const cache = new ResourceCache(fetcher);

    await expect(cache.load('k', 'u', controller.signal)).rejects.toMatchObject(
      {
        name: 'AbortError',
      },
    );
    expect(fetcher).toHaveBeenLastCalledWith('u', controller.signal);
    expect(cache.peek('k')).toBeUndefined();
    await expect(cache.load('k', 'u')).resolves.toBe('retried');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('starts a fresh load immediately after aborting a signaled load', async () => {
    let resolveFirstFetch: (value: string) => void = () => {};
    const controller = new AbortController();
    const fetcher = jest
      .fn<Promise<string>, [string, AbortSignal | undefined]>()
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveFirstFetch = resolve;
          }),
      )
      .mockResolvedValueOnce('fresh');
    const cache = new ResourceCache(fetcher);

    const abortedLoad = cache.load('k', 'u', controller.signal);
    controller.abort();
    const freshLoad = cache.load('k', 'u');
    resolveFirstFetch('stale');

    await expect(abortedLoad).rejects.toMatchObject({ name: 'AbortError' });
    await expect(freshLoad).resolves.toBe('fresh');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('allows a retry after a failed fetch', async () => {
    const fetcher = jest
      .fn<Promise<string>, [string]>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('ok');
    const cache = new ResourceCache(fetcher);
    await expect(cache.load('k', 'u')).rejects.toThrow('boom');
    expect(await cache.load('k', 'u')).toBe('ok');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('prefetches into the cache and serves the next load from it', async () => {
    const fetcher = jest.fn(async (url: string) => `value:${url}`);
    const cache = new ResourceCache(fetcher);
    cache.prefetch('k', 'u');
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.peek('k')).toBe('value:u');
    expect(await cache.load('k', 'u')).toBe('value:u');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not prefetch a key that is already cached', async () => {
    const fetcher = jest.fn(async (url: string) => `value:${url}`);
    const cache = new ResourceCache(fetcher);
    await cache.load('k', 'u');
    cache.prefetch('k', 'u');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('replaces an older cached detail when a newer background delivery arrives', async () => {
    let response = 'older';
    const fetcher = jest.fn(async () => response);
    const cache = new ResourceCache<string>(fetcher);
    await cache.load('k', 'u');
    response = 'newer';

    cache.prefetch('k', 'u');
    await Promise.resolve();
    await Promise.resolve();

    expect(cache.peek('k')).toBe('newer');
  });

  it('does not start a second prefetch while one is in flight', async () => {
    const fetcher = jest.fn(() => new Promise<string>(() => {}));
    const cache = new ResourceCache(fetcher);
    cache.prefetch('k', 'u');
    cache.prefetch('k', 'u');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('swallows prefetch errors and leaves the key uncached', async () => {
    const fetcher = jest
      .fn<Promise<string>, [string]>()
      .mockRejectedValue(new Error('boom'));
    const cache = new ResourceCache(fetcher);
    cache.prefetch('k', 'u');
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.peek('k')).toBeUndefined();
  });

  it('invalidate removes a cached value so the next load refetches', async () => {
    const fetcher = jest.fn(async (url: string) => `value:${url}`);
    const cache = new ResourceCache(fetcher);
    await cache.load('k', 'u');
    cache.invalidate('k');
    expect(cache.peek('k')).toBeUndefined();
    await cache.load('k', 'u');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('suppresses a prefetch while an invalidated prefetch is in flight, and drops the superseded result', async () => {
    const resolvers: Array<(value: string) => void> = [];
    const fetcher = jest.fn(
      (): Promise<string> =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const cache = new ResourceCache<string>(fetcher);
    cache.prefetch('k', 'u');
    cache.invalidate('k');
    cache.prefetch('k', 'u');
    expect(fetcher).toHaveBeenCalledTimes(1);
    resolvers[0]('superseded');
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.peek('k')).toBeUndefined();
  });
});

describe('runWithConcurrency', () => {
  it('never exceeds the concurrency limit', async () => {
    let active = 0;
    let maxActive = 0;
    const makeTask = () => async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    };
    const tasks = Array.from({ length: 6 }, makeTask);
    await runWithConcurrency(tasks, 2);
    expect(maxActive).toBeLessThanOrEqual(2);
  });
});

describe('ResourceCache refresh', () => {
  it('fetches again even when a copy is cached and stores the newer value', async () => {
    let serverValue = 'old';
    const fetcher = jest.fn(async () => serverValue);
    const cache = new ResourceCache<string>(fetcher);
    await cache.load('k', 'u');
    serverValue = 'new';
    await expect(cache.refresh('k', 'u')).resolves.toBe('new');
    expect(cache.peek('k')).toBe('new');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('shares one request between concurrent refreshes of the same key', async () => {
    const fetcher = jest.fn(async () => 'value');
    const cache = new ResourceCache<string>(fetcher);
    await Promise.all([cache.refresh('k', 'u'), cache.refresh('k', 'u')]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps the cached copy when the refresh fails', async () => {
    const fetcher = jest
      .fn<Promise<string>, []>()
      .mockResolvedValueOnce('old')
      .mockRejectedValueOnce(new Error('offline'));
    const cache = new ResourceCache<string>(fetcher);
    await cache.load('k', 'u');
    await expect(cache.refresh('k', 'u')).rejects.toThrow('offline');
    expect(cache.peek('k')).toBe('old');
  });

  it('does not reuse a load that started before the refresh, so the refresh reflects the server now', async () => {
    let serverValue = 'before';
    const resolvers: Array<(value: string) => void> = [];
    const fetcher = jest.fn(
      (): Promise<string> =>
        new Promise<string>((resolve) => {
          const captured = serverValue;
          resolvers.push(() => resolve(captured));
        }),
    );
    const cache = new ResourceCache<string>(fetcher);
    const earlierLoad = cache.load('k', 'u');
    serverValue = 'after';
    const refreshed = cache.refresh('k', 'u');
    for (const resolve of resolvers) {
      resolve('');
    }
    await earlierLoad;
    await expect(refreshed).resolves.toBe('after');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps the newer refreshed value when an older prefetch resolves afterwards', async () => {
    const resolvers: Array<() => void> = [];
    let serverValue = 'older';
    const fetcher = jest.fn(
      (): Promise<string> =>
        new Promise<string>((resolve) => {
          const captured = serverValue;
          resolvers.push(() => resolve(captured));
        }),
    );
    const cache = new ResourceCache<string>(fetcher);
    cache.prefetch('k', 'u');
    serverValue = 'newer';
    const refreshed = cache.refresh('k', 'u');
    resolvers[1]();
    await refreshed;
    resolvers[0]();
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.peek('k')).toBe('newer');
  });

  it('does not let a request that started before an invalidation write its value afterwards', async () => {
    let resolveFetch: (() => void) | undefined;
    const cache = new ResourceCache<string>(
      () =>
        new Promise<string>((resolve) => {
          resolveFetch = () => resolve('stale');
        }),
    );
    const pending = cache.load('k', 'u');
    cache.invalidate('k');
    resolveFetch?.();
    await pending;
    expect(cache.peek('k')).toBeUndefined();
  });

  it('notifies subscribers of refreshed values until they unsubscribe', async () => {
    const cache = new ResourceCache<string>(async () => 'value');
    const listener = jest.fn();
    const unsubscribe = cache.subscribeToRefreshed(listener);
    await cache.refresh('k', 'u');
    expect(listener).toHaveBeenCalledWith('k');
    unsubscribe();
    await cache.refresh('k2', 'u');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('ResourceCache local copy', () => {
  it('reads the local copy through the given reader without touching the memory cache', async () => {
    const cache = new ResourceCache<string>(
      async () => 'network',
      async (url) => `local:${url}`,
    );

    await expect(cache.readLocal('u')).resolves.toBe('local:u');
    expect(cache.peek('k')).toBeUndefined();
  });

  it('reports no local copy when no reader is given', async () => {
    const cache = new ResourceCache<string>(async () => 'network');

    await expect(cache.readLocal('u')).resolves.toBeUndefined();
  });

  it('reports no local copy and logs when the reader fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new ResourceCache<string>(
      async () => 'network',
      async () => {
        throw new Error('unreadable');
      },
    );

    await expect(cache.readLocal('u')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
