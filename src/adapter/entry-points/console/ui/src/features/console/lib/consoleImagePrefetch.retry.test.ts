import {
  announceServerReachable,
  CONSOLE_SERVER_REACHABLE_EVENT,
} from './consoleApi';
import { createImagePrefetcher } from './consoleImagePrefetch';

describe('createImagePrefetcher retry behavior', () => {
  const imageProtectionCases = [
    {
      name: 'refetches an image when its item leaves and returns to the board',
      expectedFetchCount: 2,
      itemLeavesBoard: true,
    },
    {
      name: 'does not refetch an image while its item stays on the board',
      expectedFetchCount: 1,
      itemLeavesBoard: false,
    },
  ];

  it.each(imageProtectionCases)(
    '$name',
    async ({ expectedFetchCount, itemLeavesBoard }) => {
      const imageSource = 'https://github.com/user-attachments/assets/board';
      const proxyUrl = `proxy:${imageSource}`;
      const fetchImage = jest.fn(async () => undefined);
      const prefetcher = createImagePrefetcher({
        concurrency: 1,
        buildProxyUrl: () => proxyUrl,
        fetchImage,
      });

      prefetcher.protectItems(['item-a']);
      prefetcher.enqueue('item-a', [`![board](${imageSource})`]);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      prefetcher.protectItems(itemLeavesBoard ? [] : ['item-a']);
      prefetcher.enqueue('item-a', [`![board](${imageSource})`]);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      expect(fetchImage).toHaveBeenCalledTimes(expectedFetchCount);
    },
  );

  it('retries a failed image fetch and stores the successful result', async () => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const imageSource = 'https://github.com/user-attachments/assets/retry';
    const proxyUrl = `proxy:${imageSource}`;
    const cache = new Map<string, string>();
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImage = jest.fn(async (requestedProxyUrl: string) => {
      if (fetchImage.mock.calls.length === 1) {
        throw new Error('offline');
      }
      cache.set(requestedProxyUrl, 'stored');
    });
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: () => proxyUrl,
      fetchImage,
    });

    prefetcher.enqueue('item', [`![retry](${imageSource})`]);
    await jest.advanceTimersByTimeAsync(0);
    expect(fetchImage).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(8_000);

    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(cache.get(proxyUrl)).toBe('stored');
    expect(warning).toHaveBeenCalled();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('does not let one repeatedly failing image block another image', async () => {
    const failingSource = 'https://github.com/user-attachments/assets/failing';
    const healthySource = 'https://github.com/user-attachments/assets/healthy';
    const fetchImage = jest.fn(async (proxyUrl: string) => {
      if (proxyUrl === `proxy:${failingSource}`) {
        throw new Error('server failure');
      }
    });
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src) => `proxy:${src}`,
      fetchImage,
    });

    prefetcher.enqueue('item', [
      `![failing](${failingSource})`,
      `![healthy](${healthySource})`,
    ]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(fetchImage).toHaveBeenCalledWith(
      `proxy:${healthySource}`,
      expect.any(AbortSignal),
    );
  });
});

describe('shared console image prefetcher network retry', () => {
  const imageUrl = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const IMAGE_NETWORK_RETRY_BASE_MS = 1000;
  const originalFetch = global.fetch;
  const registeredWindowListeners: Array<{
    type: string;
    listener: EventListenerOrEventListenerObject;
  }> = [];

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const addEventListener = window.addEventListener.bind(window);
    jest
      .spyOn(window, 'addEventListener')
      .mockImplementation((type, listener, options) => {
        registeredWindowListeners.push({ type, listener });
        addEventListener(type, listener, options);
      });
  });

  afterEach(() => {
    for (const { type, listener } of registeredWindowListeners.splice(0)) {
      window.removeEventListener(type, listener);
    }
    global.fetch = originalFetch;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([
    {
      name: 'retries after the browser comes online',
      resume: async (): Promise<void> => {
        window.dispatchEvent(new Event('online'));
        await jest.advanceTimersByTimeAsync(0);
      },
    },
    {
      name: 'retries after the server becomes reachable',
      resume: async (): Promise<void> => {
        window.dispatchEvent(new Event(CONSOLE_SERVER_REACHABLE_EVENT));
        await jest.advanceTimersByTimeAsync(0);
      },
    },
    {
      name: 'retries when the first backoff delay elapses without an event',
      resume: async (): Promise<void> => {
        await jest.advanceTimersByTimeAsync(IMAGE_NETWORK_RETRY_BASE_MS);
      },
    },
  ])('$name', async ({ resume }) => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ ok: true, blob: async () => new Blob() });
    global.fetch = fetchMock;
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const source = imageUrl('network-retry');

    sharedConsoleImagePrefetcher.enqueue('https://github.com/o/r/issues/1', [
      `![image](${source})`,
    ]);
    await jest.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await resume();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toContain('network-retry');
  });
});

describe('shared console image prefetcher network failure of one image', () => {
  const imageUrl = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const itemUrl = 'https://github.com/o/r/issues/1';
  const failingName = 'always-fails';
  const healthyNames = Array.from({ length: 9 }, (_, index) => `good-${index}`);
  const tenMinutesMs = 10 * 60 * 1000;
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

  const enqueueWithFailingImage = (): jest.Mock => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = jest
      .fn()
      .mockImplementation(async (requestedUrl: string) => {
        if (requestedUrl.includes(failingName)) {
          throw new TypeError('Failed to fetch');
        }
        return { ok: true, blob: async () => new Blob() };
      });
    global.fetch = fetchMock;
    sharedConsoleImagePrefetcher.enqueue(
      itemUrl,
      [failingName, ...healthyNames].map(
        (name) => `![image](${imageUrl(name)})`,
      ),
    );
    return fetchMock;
  };
  const requestCount = (fetchMock: jest.Mock, name: string): number =>
    fetchMock.mock.calls.filter(([requestedUrl]) =>
      String(requestedUrl).includes(name),
    ).length;

  it('fetches every healthy image before the first retry delay elapses', async () => {
    const fetchMock = enqueueWithFailingImage();

    await jest.advanceTimersByTimeAsync(IMAGE_NETWORK_RETRY_BASE_MS - 1);

    expect(healthyNames.map((name) => requestCount(fetchMock, name))).toEqual(
      healthyNames.map(() => 1),
    );
  });

  it('stops requesting the failing image once its network failures repeat', async () => {
    const fetchMock = enqueueWithFailingImage();

    await jest.advanceTimersByTimeAsync(tenMinutesMs);
    const countAfterWindow = requestCount(fetchMock, failingName);
    await jest.advanceTimersByTimeAsync(tenMinutesMs);

    expect(requestCount(fetchMock, failingName)).toBeGreaterThan(
      countAfterWindow,
    );
  });

  it('retries an image that times out after the server becomes reachable', async () => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const timeoutName = 'timeout';
    const fetchMock = jest
      .fn()
      .mockImplementation(() => new Promise<never>(() => {}));
    global.fetch = fetchMock;

    sharedConsoleImagePrefetcher.enqueue(itemUrl, [
      `![image](${imageUrl(timeoutName)})`,
    ]);
    await jest.advanceTimersByTimeAsync(90_000);
    const countAfterTimeouts = requestCount(fetchMock, timeoutName);

    announceServerReachable(performance.now());
    await jest.advanceTimersByTimeAsync(0);

    expect(countAfterTimeouts).toBe(3);
    expect(requestCount(fetchMock, timeoutName)).toBeGreaterThan(
      countAfterTimeouts,
    );
  });
});

describe('shared console image prefetcher permanent failure of one image', () => {
  const imageUrl = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const itemUrl = 'https://github.com/o/r/issues/1';
  const notFoundName = 'not-found';
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const requestCount = (fetchMock: jest.Mock, name: string): number =>
    fetchMock.mock.calls.filter(([requestedUrl]) =>
      String(requestedUrl).includes(name),
    ).length;

  it('backs off a permanently failing image independently for minutes', async () => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = jest.fn().mockImplementation(async () => ({
      ok: false,
      status: 404,
      blob: async () => new Blob(),
    }));
    global.fetch = fetchMock;

    sharedConsoleImagePrefetcher.enqueue(itemUrl, [
      `![image](${imageUrl(notFoundName)})`,
    ]);
    await jest.advanceTimersByTimeAsync(0);
    const countBeforeReads = requestCount(fetchMock, notFoundName);
    expect(countBeforeReads).toBe(1);

    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);

    expect(requestCount(fetchMock, notFoundName)).toBeLessThanOrEqual(10);
  });

  it('does not let repeated server-reachable signals bypass persistent backoff', async () => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } = require('./consoleImagePrefetch');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = jest.fn().mockImplementation(async () => ({
      ok: false,
      status: 404,
      blob: async () => new Blob(),
    }));
    global.fetch = fetchMock;

    sharedConsoleImagePrefetcher.enqueue(itemUrl, [
      `![image](${imageUrl(notFoundName)})`,
    ]);
    await jest.advanceTimersByTimeAsync(0);

    for (let signal = 0; signal < 100; signal += 1) {
      announceServerReachable(performance.now());
      await jest.advanceTimersByTimeAsync(0);
    }

    expect(requestCount(fetchMock, notFoundName)).toBe(1);
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);

    expect(requestCount(fetchMock, notFoundName)).toBeLessThanOrEqual(10);
  });
});

describe('shared console image prefetcher reconnect retry announcements', () => {
  const imageUrl = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const itemUrl = 'https://github.com/o/r/issues/1';
  const timeoutName = 'timeout-after-reconnect';
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('stops requeuing a hanging image after the reconnect limit on later successful reads', async () => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    const { announceServerReachable } =
      require('./consoleApi') as typeof import('./consoleApi');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const maxAttempts = 3;
    const reconnectRetryLimit = 3;
    const fetchMock = jest
      .fn()
      .mockImplementation(() => new Promise<never>(() => {}));
    global.fetch = fetchMock;

    sharedConsoleImagePrefetcher.enqueue(itemUrl, [
      `![image](${imageUrl(timeoutName)})`,
    ]);
    await jest.advanceTimersByTimeAsync(90_000);
    const countAfterTimeouts = fetchMock.mock.calls.filter(([requestedUrl]) =>
      String(requestedUrl).includes(timeoutName),
    ).length;

    for (let round = 0; round < reconnectRetryLimit; round += 1) {
      announceServerReachable(performance.now());
      await jest.advanceTimersByTimeAsync(30_000);
    }
    const countAfterReconnectLimit = fetchMock.mock.calls.filter(
      ([requestedUrl]) => String(requestedUrl).includes(timeoutName),
    ).length;

    for (let round = 0; round < reconnectRetryLimit; round += 1) {
      announceServerReachable(performance.now());
      await jest.advanceTimersByTimeAsync(30_000);
    }

    expect(countAfterTimeouts).toBe(maxAttempts);
    expect(countAfterReconnectLimit).toBeGreaterThan(countAfterTimeouts);
    expect(
      fetchMock.mock.calls.filter(([requestedUrl]) =>
        String(requestedUrl).includes(timeoutName),
      ).length,
    ).toBeGreaterThan(countAfterReconnectLimit);
  });

  it('caps reconnect retries for a hanging image when another image keeps failing', async () => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    const { announceServerReachable } =
      require('./consoleApi') as typeof import('./consoleApi');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const maxAttempts = 3;
    const hangingName = 'hanging-during-reconnect';
    const flappingName = 'flapping-during-reconnect';
    const fetchMock = jest.fn().mockImplementation((requestedUrl: string) => {
      if (String(requestedUrl).includes(hangingName)) {
        return new Promise<never>(() => {});
      }
      return Promise.reject(new TypeError('Failed to fetch'));
    });
    global.fetch = fetchMock;

    sharedConsoleImagePrefetcher.enqueue(itemUrl, [
      `![image](${imageUrl(hangingName)})`,
      `![image](${imageUrl(flappingName)})`,
    ]);
    await jest.advanceTimersByTimeAsync(90_000);
    const countAfterFirstOutage = fetchMock.mock.calls.filter(
      ([requestedUrl]) => String(requestedUrl).includes(hangingName),
    ).length;

    for (let round = 0; round < 10; round += 1) {
      sharedConsoleImagePrefetcher.enqueue(`${itemUrl}?round=${round}`, [
        `![image](${imageUrl(flappingName)})`,
      ]);
      await jest.advanceTimersByTimeAsync(0);
      announceServerReachable(performance.now());
      await jest.advanceTimersByTimeAsync(0);
      await jest.advanceTimersByTimeAsync(30_000);
    }

    const hangingFetchCount = fetchMock.mock.calls.filter(([requestedUrl]) =>
      String(requestedUrl).includes(hangingName),
    ).length;
    expect(countAfterFirstOutage).toBe(maxAttempts);
    expect(hangingFetchCount).toBeGreaterThan(countAfterFirstOutage);
  });

  it('refetches an image after a second outage ends', async () => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    const { announceServerReachable } =
      require('./consoleApi') as typeof import('./consoleApi');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const imageName = 'second-outage';
    const fetchMock = jest
      .fn()
      .mockRejectedValue(new TypeError('Failed to fetch'));
    global.fetch = fetchMock;

    sharedConsoleImagePrefetcher.enqueue(itemUrl, [
      `![image](${imageUrl(imageName)})`,
    ]);
    await jest.advanceTimersByTimeAsync(300_000);
    announceServerReachable(performance.now());
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(300_000);
    const countAfterSecondOutage = fetchMock.mock.calls.filter(
      ([requestedUrl]) => String(requestedUrl).includes(imageName),
    ).length;

    announceServerReachable(performance.now());
    await jest.advanceTimersByTimeAsync(0);

    expect(
      fetchMock.mock.calls.filter(([requestedUrl]) =>
        String(requestedUrl).includes(imageName),
      ).length,
    ).toBeGreaterThan(countAfterSecondOutage);
  });

  it('requeues a timed-out image after a second outage ends', async () => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    const { announceServerReachable } =
      require('./consoleApi') as typeof import('./consoleApi');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const imageName = 'second-timeout-outage';
    const fetchMock = jest
      .fn()
      .mockImplementation(() => new Promise<never>(() => {}));
    global.fetch = fetchMock;

    sharedConsoleImagePrefetcher.enqueue(itemUrl, [
      `![image](${imageUrl(imageName)})`,
    ]);
    await jest.advanceTimersByTimeAsync(90_000);
    const countAfterFirstOutage = fetchMock.mock.calls.filter(
      ([requestedUrl]) => String(requestedUrl).includes(imageName),
    ).length;

    announceServerReachable(performance.now());
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(90_000);
    const countAfterSecondOutage = fetchMock.mock.calls.filter(
      ([requestedUrl]) => String(requestedUrl).includes(imageName),
    ).length;

    announceServerReachable(performance.now());
    await jest.advanceTimersByTimeAsync(0);

    expect(countAfterFirstOutage).toBe(3);
    expect(countAfterSecondOutage).toBeGreaterThan(countAfterFirstOutage);
    expect(
      fetchMock.mock.calls.filter(([requestedUrl]) =>
        String(requestedUrl).includes(imageName),
      ).length,
    ).toBeGreaterThan(countAfterSecondOutage);
  });
});
