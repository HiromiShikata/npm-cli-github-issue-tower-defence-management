import { createImagePrefetcher } from './consoleImagePrefetch';

const flushMicrotasks = async (): Promise<void> => {
  for (let step = 0; step < 50; step += 1) {
    await Promise.resolve();
  }
};

describe('createImagePrefetcher whenIdle', () => {
  it('resolves only after every queued and in-flight image has finished', async () => {
    const releases: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    });
    prefetcher.enqueue('item-a', [
      '![one](https://github.com/user-attachments/assets/one)',
      '![two](https://github.com/user-attachments/assets/two)',
    ]);
    let idle = false;
    const idlePromise = prefetcher.whenIdle().then(() => {
      idle = true;
    });

    await flushMicrotasks();
    expect(idle).toBe(false);

    releases[0]();
    await flushMicrotasks();
    expect(releases).toHaveLength(2);
    expect(idle).toBe(false);

    releases[1]();
    await idlePromise;
    expect(idle).toBe(true);
  });

  it('resolves at once when nothing is pending', async () => {
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: async () => undefined,
    });

    await expect(prefetcher.whenIdle()).resolves.toBeUndefined();
  });
});

describe('shared console image prefetcher whenIdle during a network retry', () => {
  const IMAGE_NETWORK_RETRY_BASE_MS = 1000;
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('stays busy until an image that failed with a network error has been retried', async () => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ ok: true, blob: async () => new Blob() });
    global.fetch = fetchMock;
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    sharedConsoleImagePrefetcher.enqueue('https://github.com/o/r/issues/1', [
      '![image](https://github.com/user-attachments/assets/idle-retry)',
    ]);
    let idle = false;
    void sharedConsoleImagePrefetcher.whenIdle().then(() => {
      idle = true;
    });

    await jest.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sharedConsoleImagePrefetcher.isIdle()).toBe(false);
    expect(idle).toBe(false);

    await jest.advanceTimersByTimeAsync(IMAGE_NETWORK_RETRY_BASE_MS);
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sharedConsoleImagePrefetcher.isIdle()).toBe(true);
    expect(idle).toBe(true);
  });
});
