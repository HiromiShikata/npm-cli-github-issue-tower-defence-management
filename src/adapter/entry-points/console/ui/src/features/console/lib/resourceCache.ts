export type ResourceFetcher<T> = (
  url: string,
  signal?: AbortSignal,
  onNetworkSource?: (value: T, asOf?: number) => void,
  onNetworkFailure?: (cause: unknown) => void,
) => Promise<T>;

export const RESOURCE_CACHE_MAX_ENTRIES = 200;

const storeWithinBound = <V>(
  cache: Map<string, V>,
  key: string,
  value: V,
): void => {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > RESOURCE_CACHE_MAX_ENTRIES) {
    const leastRecentlyUsedKey = cache.keys().next().value;
    if (leastRecentlyUsedKey === undefined) {
      return;
    }
    cache.delete(leastRecentlyUsedKey);
  }
};

export class ResourceCache<T> {
  private readonly cache = new Map<string, T>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly prefetchInFlight = new Map<
    string,
    { promise: Promise<T>; sequence: number }
  >();
  private readonly refreshInFlight = new Map<string, Promise<T>>();
  private requestSequence = 0;
  private readonly appliedSequenceByKey = new Map<string, number>();
  private readonly asOfByKey = new Map<string, number | null>();
  private lastRequestAsOf = 0;
  private readonly listeners = new Set<(key: string) => void>();
  private readonly failureListeners = new Set<(key: string) => void>();
  private readonly localAsOfByUrl = new Map<string, number | undefined>();

  constructor(
    private readonly fetcher: ResourceFetcher<T>,
    private readonly localReader?: (url: string) => Promise<T | undefined>,
    private readonly servedFromLocalCopy?: (url: string) => boolean,
    private readonly sourceAsOf?: (url: string) => number | undefined,
  ) {}

  wasServedFromLocalCopy = (url: string): boolean =>
    this.servedFromLocalCopy?.(url) ?? false;

  readLocal = async (url: string): Promise<T | undefined> => {
    if (this.localReader === undefined) {
      return undefined;
    }
    try {
      const value = await this.localReader(url);
      this.localAsOfByUrl.set(url, this.sourceAsOf?.(url));
      return value;
    } catch (cause: unknown) {
      console.warn('Failed to read the local copy of a resource:', cause);
      return undefined;
    }
  };

  seedLocal(key: string, url: string, value: T, notify = false): void {
    this.seed(key, value, notify, this.localAsOfByUrl.get(url));
  }

  private commit(key: string, value: T, sequence: number, asOf?: number): void {
    if ((this.appliedSequenceByKey.get(key) ?? 0) > sequence) {
      return;
    }
    if (this.cache.has(key)) {
      const currentAsOf = this.asOfByKey.get(key) ?? null;
      if (
        (asOf === undefined && currentAsOf !== null) ||
        (asOf !== undefined && currentAsOf !== null && asOf <= currentAsOf)
      ) {
        return;
      }
    }
    this.appliedSequenceByKey.set(key, sequence);
    this.asOfByKey.set(key, asOf ?? null);
    storeWithinBound(this.cache, key, value);
  }

  private requestAsOf = (): number => {
    this.lastRequestAsOf = Math.max(
      performance.timeOrigin + performance.now(),
      this.lastRequestAsOf + 1,
    );
    return this.lastRequestAsOf;
  };

  peek = (key: string): T | undefined => this.cache.get(key);

  has = (key: string): boolean => this.cache.has(key);

  load = (key: string, url: string, signal?: AbortSignal): Promise<T> => {
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return Promise.resolve(cached);
    }
    const pending = this.inFlight.get(key);
    if (pending !== undefined) {
      return pending;
    }
    const sequence = ++this.requestSequence;
    const asOf = this.sourceAsOf?.(url) ?? this.requestAsOf();
    const fetchPromise =
      signal === undefined ? this.fetcher(url) : this.fetcher(url, signal);
    let promise: Promise<T>;
    let trackedPromise: Promise<T> | undefined;
    if (signal === undefined) {
      promise = fetchPromise;
    } else {
      promise = new Promise<T>((resolve, reject) => {
        const abort = (): void => {
          const error = new Error('The resource load was aborted');
          error.name = 'AbortError';
          if (
            trackedPromise !== undefined &&
            this.inFlight.get(key) === trackedPromise
          ) {
            this.inFlight.delete(key);
          }
          reject(error);
        };
        if (signal.aborted) {
          abort();
          return;
        }
        signal.addEventListener('abort', abort, { once: true });
        fetchPromise.then(
          (value) => {
            signal.removeEventListener('abort', abort);
            resolve(value);
          },
          (cause: unknown) => {
            signal.removeEventListener('abort', abort);
            reject(cause);
          },
        );
      });
    }
    promise = promise
      .then((value) => {
        this.commit(key, value, sequence, asOf);
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(key) === promise) {
          this.inFlight.delete(key);
        }
      });
    trackedPromise = promise;
    if (signal?.aborted) {
      return promise;
    }
    this.inFlight.set(key, promise);
    return promise;
  };

  refresh = (key: string, url: string): Promise<T> => {
    const pending = this.refreshInFlight.get(key);
    if (pending !== undefined) {
      return pending;
    }
    const sequence = ++this.requestSequence;
    const requestAsOf = this.requestAsOf();
    let networkSourceReported = false;
    let networkAsOf = requestAsOf;
    const promise: Promise<T> = this.fetcher(
      url,
      undefined,
      (value, asOf) => {
        networkSourceReported = true;
        networkAsOf = asOf ?? this.sourceAsOf?.(url) ?? requestAsOf;
        this.commit(key, value, sequence, networkAsOf);
        for (const listener of this.listeners) listener(key);
      },
      () => {
        for (const listener of this.failureListeners) listener(key);
      },
    )
      .then((value) => {
        this.commit(
          key,
          value,
          sequence,
          networkSourceReported ||
            (this.localReader === undefined &&
              !this.wasServedFromLocalCopy(url))
            ? networkAsOf
            : this.sourceAsOf?.(url),
        );
        if (!networkSourceReported) {
          for (const listener of this.listeners) {
            listener(key);
          }
        }
        return value;
      })
      .finally(() => {
        if (this.refreshInFlight.get(key) === promise) {
          this.refreshInFlight.delete(key);
        }
      });
    this.refreshInFlight.set(key, promise);
    return promise;
  };

  refreshOrJoinPrefetch = (key: string, url: string): Promise<T> => {
    const joinable = this.prefetchInFlight.get(key);
    if (
      joinable === undefined ||
      (this.appliedSequenceByKey.get(key) ?? 0) > joinable.sequence
    ) {
      return this.refresh(key, url);
    }
    return joinable.promise.then(
      (value) =>
        (this.appliedSequenceByKey.get(key) ?? 0) > joinable.sequence
          ? this.refresh(key, url)
          : value,
      () => this.refresh(key, url),
    );
  };

  subscribeToRefreshed = (listener: (key: string) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  subscribeToRefreshFailed = (
    listener: (key: string) => void,
  ): (() => void) => {
    this.failureListeners.add(listener);
    return () => {
      this.failureListeners.delete(listener);
    };
  };

  prefetch = (key: string, url: string): void => {
    if (this.inFlight.has(key) || this.prefetchInFlight.has(key)) {
      return;
    }
    const sequence = ++this.requestSequence;
    const requestAsOf = this.requestAsOf();
    let networkSourceReported = false;
    let networkAsOf = requestAsOf;
    let resolvePending: (value: T) => void = () => {};
    let rejectPending: (cause: unknown) => void = () => {};
    const pending = new Promise<T>((resolve, reject) => {
      resolvePending = resolve;
      rejectPending = reject;
    });
    const fetch = (): void => {
      void this.fetcher(url, undefined, (value, asOf) => {
        networkSourceReported = true;
        networkAsOf = asOf ?? this.sourceAsOf?.(url) ?? requestAsOf;
        this.commit(key, value, sequence, networkAsOf);
        for (const listener of this.listeners) listener(key);
      }).then((value) => {
        this.commit(
          key,
          value,
          sequence,
          networkSourceReported
            ? networkAsOf
            : (this.sourceAsOf?.(url) ?? requestAsOf),
        );
        for (const listener of this.listeners) listener(key);
        resolvePending(value);
      }, rejectPending);
    };
    if (this.cache.has(key)) queueMicrotask(fetch);
    else fetch();
    this.prefetchInFlight.set(key, { promise: pending, sequence });
    pending
      .catch(() => {})
      .finally(() => {
        if (this.prefetchInFlight.get(key)?.promise === pending) {
          this.prefetchInFlight.delete(key);
        }
      });
  };

  seed(key: string, value: T, notify = false, asOf?: number): void {
    if (this.cache.has(key)) {
      const currentAsOf = this.asOfByKey.get(key) ?? null;
      if (
        (asOf === undefined && currentAsOf !== null) ||
        (asOf !== undefined && currentAsOf !== null && asOf <= currentAsOf)
      )
        return;
    }
    this.asOfByKey.set(key, asOf ?? null);
    this.appliedSequenceByKey.set(key, this.requestSequence);
    storeWithinBound(this.cache, key, value);
    if (notify) {
      for (const listener of this.listeners) listener(key);
    }
  }

  invalidate = (key: string): void => {
    this.appliedSequenceByKey.set(key, ++this.requestSequence);
    this.cache.delete(key);
    this.asOfByKey.delete(key);
  };
}

export const runWithConcurrency = async (
  tasks: (() => Promise<unknown>)[],
  limit: number,
): Promise<void> => {
  let index = 0;
  const workers = Array.from(
    { length: Math.min(limit, tasks.length) },
    async () => {
      while (index < tasks.length) {
        const current = tasks[index];
        index += 1;
        await current();
      }
    },
  );
  await Promise.all(workers);
};
