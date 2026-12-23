import {
  type ConsoleApiClient,
  ConsoleNetworkError,
  ConsoleRateLimitedError,
  ConsoleServerError,
} from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  type ItemDetailSignatureStore,
} from './consoleItemDetailPrefetch';
import { serverErrorRetryDelayMs } from './consoleServerErrorRetry';

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

let fakeTimersEnabled = false;

const flushAll = async (): Promise<void> => {
  if (fakeTimersEnabled) {
    await jest.runOnlyPendingTimersAsync();
    return;
  }
  for (let index = 0; index < 100; index += 1) await tick();
};

const target: ItemDetailPrefetchTarget = {
  url: 'https://example.invalid/issues/1',
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: 'signature-1',
};

const createSignatureStore = (): {
  store: ItemDetailSignatureStore;
  signatures: () => Record<string, string>;
} => {
  let stored: Record<string, string> = {};
  return {
    store: {
      load: () => ({ ...stored }),
      save: (signatures) => {
        stored = { ...signatures };
      },
    },
    signatures: () => ({ ...stored }),
  };
};

const createClient = (
  failure: Error | null,
  failCount: number,
): { client: ConsoleApiClient; bodyAttempts: () => number } => {
  let bodyAttemptCount = 0;
  const client: ConsoleApiClient = {
    fetchItemBody: async () => {
      bodyAttemptCount += 1;
      if (failure !== null && bodyAttemptCount <= failCount) {
        throw failure;
      }
      return 'body';
    },
    fetchComments: async () => [],
    fetchCrossReferences: async () => [],
    fetchPrFiles: async () => [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () => [],
    fetchIssueState: async () => ({}) as never,
    fetchPullRequestStatus: async () => ({}) as never,
  };
  return { client, bodyAttempts: () => bodyAttemptCount };
};

describe('item detail prefetch retries', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    fakeTimersEnabled = true;
  });

  afterEach(() => {
    jest.useRealTimers();
    fakeTimersEnabled = false;
  });

  it.each([
    {
      name: 'ConsoleServerError',
      failure: new ConsoleServerError('server failed', 500),
    },
    {
      name: 'ConsoleRateLimitedError',
      failure: new ConsoleRateLimitedError('rate limited', 429),
    },
    { name: 'generic Error', failure: new Error('unexpected failure') },
  ])(
    '$name succeeds on the second attempt and stores its signature',
    async ({ failure }) => {
      const { store, signatures } = createSignatureStore();
      const { client, bodyAttempts } = createClient(failure, 1);
      const prefetcher = createItemDetailPrefetcher({
        client,
        signatureStore: store,
        hasLocalCopy: async () => false,
        concurrency: 1,
        onNetworkFailure: jest.fn(),
      });

      await prefetcher.enqueue([target]);
      await jest.advanceTimersByTimeAsync(0);
      if (failure instanceof ConsoleServerError) {
        await jest.advanceTimersByTimeAsync(serverErrorRetryDelayMs(1));
        await jest.runOnlyPendingTimersAsync();
      }
      await flushAll();

      expect(bodyAttempts()).toBe(2);
      expect(signatures()[target.url]).toBe(target.signature);
    },
  );
});

describe('item detail prefetch retry exhaustion', () => {
  it('drops an item after three failed attempts without a fourth attempt', async () => {
    const { store, signatures } = createSignatureStore();
    const { client, bodyAttempts } = createClient(new Error('always fails'), 4);
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([target]);
    await flushAll();

    expect(bodyAttempts()).toBe(3);
    expect(signatures()[target.url]).toBeUndefined();
  });

  it('pauses a network failure, requeues it at the head, and reports it once', async () => {
    const onNetworkFailure = jest.fn();
    const { client, bodyAttempts } = createClient(
      new ConsoleNetworkError('offline'),
      1,
    );
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createSignatureStore().store,
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure,
    });

    await prefetcher.enqueue([target]);
    await tick();

    expect(bodyAttempts()).toBe(1);
    expect(prefetcher.pendingCount()).toBe(1);
    expect(onNetworkFailure).toHaveBeenCalledTimes(1);
  });
});

describe('item detail prefetch network resume', () => {
  const DETAIL_NETWORK_RETRY_BASE_MS = 1000;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([
    {
      name: 'retries when the server is reachable again',
      resume: async (resumeAfterNetworkFailure: () => void): Promise<void> => {
        resumeAfterNetworkFailure();
        await jest.advanceTimersByTimeAsync(0);
      },
    },
    {
      name: 'retries when the first backoff delay elapses without a signal',
      resume: async (): Promise<void> => {
        await jest.advanceTimersByTimeAsync(DETAIL_NETWORK_RETRY_BASE_MS);
      },
    },
  ])('$name', async ({ resume }) => {
    const { client, bodyAttempts } = createClient(
      new ConsoleNetworkError('offline'),
      1,
    );
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createSignatureStore().store,
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([target]);
    await jest.advanceTimersByTimeAsync(0);
    expect(bodyAttempts()).toBe(1);

    await resume(prefetcher.resumeAfterNetworkFailure);

    expect(bodyAttempts()).toBe(2);
  });
});

describe('item detail prefetch network failure of one target', () => {
  const failingUrl = 'https://example.invalid/issues/always-fails';
  const healthyUrls = ['healthy-0', 'healthy-1'].map(
    (name) => `https://example.invalid/issues/${name}`,
  );
  const tenMinutesMs = 10 * 60 * 1000;
  const DETAIL_NETWORK_RETRY_BASE_MS = 1000;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const enqueueWithFailingTarget = async (): Promise<
    (url: string) => number
  > => {
    const requestedUrls: string[] = [];
    const client: ConsoleApiClient = {
      fetchItemBody: async (url: string) => {
        requestedUrls.push(url);
        if (url === failingUrl) throw new ConsoleNetworkError('offline');
        return 'body';
      },
      fetchComments: async () => [],
      fetchCrossReferences: async () => [],
      fetchPrFiles: async () => [],
      fetchPrCommits: async () => [],
      fetchRelatedPrs: async () => [],
      fetchIssueState: async () => ({}) as never,
      fetchPullRequestStatus: async () => ({}) as never,
    };
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createSignatureStore().store,
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });
    const targets: ItemDetailPrefetchTarget[] = [
      failingUrl,
      ...healthyUrls,
    ].map((url) => ({
      url,
      isPr: false,
      loadsRelatedPullRequests: false,
      signature: `signature-${url}`,
    }));
    await prefetcher.enqueue(targets);
    return (url: string): number =>
      requestedUrls.filter((requestedUrl) => requestedUrl === url).length;
  };

  it('fetches every healthy target as soon as the first network pause ends', async () => {
    const requestCount = await enqueueWithFailingTarget();

    await jest.advanceTimersByTimeAsync(DETAIL_NETWORK_RETRY_BASE_MS + 1);

    expect(healthyUrls.map(requestCount)).toEqual(healthyUrls.map(() => 1));
    expect(requestCount(failingUrl)).toBeLessThanOrEqual(2);
  });

  it('stops requesting the failing target once its network failures repeat', async () => {
    const requestCount = await enqueueWithFailingTarget();

    await jest.advanceTimersByTimeAsync(tenMinutesMs);
    const countAfterWindow = requestCount(failingUrl);
    await jest.advanceTimersByTimeAsync(tenMinutesMs);

    expect(requestCount(failingUrl)).toBe(countAfterWindow);
  });

  it('refetches a detail after ten network failures and a reachable resume', async () => {
    const { store, signatures } = createSignatureStore();
    const { client, bodyAttempts } = createClient(
      new ConsoleNetworkError('offline'),
      10,
    );
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([target]);
    await jest.advanceTimersByTimeAsync(60_000);
    const attemptsAfterOutage = bodyAttempts();

    prefetcher.resumeAfterNetworkFailure();
    await jest.advanceTimersByTimeAsync(0);

    expect(attemptsAfterOutage).toBe(10);
    expect(bodyAttempts()).toBe(11);
    expect(signatures()[target.url]).toBe(target.signature);
  });
});
