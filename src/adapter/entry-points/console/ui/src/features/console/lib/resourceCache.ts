export type ResourceFetcher<T> = (
  url: string,
  signal?: AbortSignal,
) => Promise<T>;

export class ResourceCache<T> {
  private readonly cache = new Map<string, T>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly prefetchInFlight = new Set<string>();

  constructor(
    private readonly fetcher: ResourceFetcher<T>,
    private readonly localReader?: (url: string) => Promise<T | undefined>,
  ) {}

  readLocal = async (url: string): Promise<T | undefined> => {
    if (this.localReader === undefined) {
      return undefined;
    }
    try {
      return await this.localReader(url);
    } catch (cause: unknown) {
      console.warn('Failed to read the local copy of a resource:', cause);
      return undefined;
    }
  };

  peek = (key: string): T | undefined => this.cache.get(key);

  has = (key: string): boolean => this.cache.has(key);

  load = (key: string, url: string, signal?: AbortSignal): Promise<T> => {
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }
    const pending = this.inFlight.get(key);
    if (pending !== undefined) {
      return pending;
    }
    const fetchPromise = this.fetcher(url, signal);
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
        this.cache.set(key, value);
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

  prefetch = (key: string, url: string): void => {
    if (
      this.cache.has(key) ||
      this.inFlight.has(key) ||
      this.prefetchInFlight.has(key)
    ) {
      return;
    }
    this.prefetchInFlight.add(key);
    this.fetcher(url)
      .then((value) => {
        this.cache.set(key, value);
      })
      .catch(() => {})
      .finally(() => {
        this.prefetchInFlight.delete(key);
      });
  };

  seed(key: string, value: T): void {
    this.cache.set(key, value);
  }

  invalidate = (key: string): void => {
    this.cache.delete(key);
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
