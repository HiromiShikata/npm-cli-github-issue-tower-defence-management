import {
  type ConsoleApiClient,
  ConsoleServerError,
  ConsoleUpstreamUnavailableError,
} from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  type ItemDetailSignatureStore,
} from './consoleItemDetailPrefetch';
import { serverErrorRetryDelayMs } from './consoleServerErrorRetry';

const target: ItemDetailPrefetchTarget = {
  url: 'https://example.invalid/issues/1',
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: 'signature-1',
};

const createStore = (): {
  store: ItemDetailSignatureStore;
  signatures: () => Record<string, string>;
} => {
  let signatures: Record<string, string> = {};
  return {
    store: {
      load: () => ({ ...signatures }),
      save: (next) => {
        signatures = { ...next };
      },
    },
    signatures: () => ({ ...signatures }),
  };
};

const createClient = (
  failure: Error,
  failCount: number,
): { client: ConsoleApiClient; bodyAttempts: () => number } => {
  let attempts = 0;
  return {
    client: {
      fetchItemBody: async () => {
        attempts += 1;
        if (attempts <= failCount) throw failure;
        return 'body';
      },
      fetchComments: async () => [],
      fetchCrossReferences: async () => [],
      fetchPrFiles: async () => [],
      fetchPrCommits: async () => [],
      fetchRelatedPrs: async () => [],
      fetchIssueState: async () => ({}) as never,
      fetchPullRequestStatus: async () => ({}) as never,
    },
    bodyAttempts: () => attempts,
  };
};

const flushPromises = async (): Promise<void> => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

const flushTimersUntil = async (condition: () => boolean): Promise<void> => {
  for (let step = 0; step < 20 && !condition(); step += 1) {
    await jest.advanceTimersByTimeAsync(0);
  }
};

describe('item detail prefetch server error retry', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('retries ConsoleServerError with server error backoff until stored', async () => {
    const { store, signatures } = createStore();
    const { client, bodyAttempts } = createClient(
      new ConsoleServerError('HTTP 500', 500),
      4,
    );
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([target]);
    await jest.advanceTimersByTimeAsync(0);
    for (let failureCount = 1; failureCount <= 4; failureCount += 1) {
      await jest.advanceTimersByTimeAsync(
        serverErrorRetryDelayMs(failureCount),
      );
      await jest.runOnlyPendingTimersAsync();
    }
    await flushPromises();

    expect(bodyAttempts()).toBe(5);
    expect(signatures()[target.url]).toBe(target.signature);
  });

  it('retries ConsoleUpstreamUnavailableError beyond reconnect and prefetch limits', async () => {
    const { store, signatures } = createStore();
    const { client, bodyAttempts } = createClient(
      new ConsoleUpstreamUnavailableError('HTTP 502', 502),
      5,
    );
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([target]);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(60000);
    await flushPromises();

    expect(bodyAttempts()).toBe(6);
    expect(signatures()[target.url]).toBe(target.signature);
  });

  it('retries a persistent 504 target without blocking a target that succeeds', async () => {
    const { store, signatures } = createStore();
    const failingUrl = target.url;
    const succeedingTarget = {
      ...target,
      url: 'https://example.invalid/issues/2',
      signature: 'signature-2',
    };
    const attempts: string[] = [];
    const client: ConsoleApiClient = {
      fetchItemBody: async (url) => {
        attempts.push(url);
        if (url === failingUrl) {
          throw new ConsoleUpstreamUnavailableError('HTTP 504', 504);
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
    const onNetworkFailure = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: store,
      hasLocalCopy: async () => true,
      concurrency: 1,
      onNetworkFailure,
    });

    await prefetcher.enqueue([target, succeedingTarget]);
    await flushTimersUntil(
      () => signatures()[succeedingTarget.url] === succeedingTarget.signature,
    );
    expect(signatures()[succeedingTarget.url]).toBe(succeedingTarget.signature);
    expect(signatures()[failingUrl]).toBeUndefined();
    expect(onNetworkFailure).not.toHaveBeenCalled();

    const retryCount = 4;
    for (let failureCount = 1; failureCount <= retryCount; failureCount += 1) {
      await jest.advanceTimersByTimeAsync(
        serverErrorRetryDelayMs(failureCount),
      );
    }
    expect(attempts.filter((url) => url === failingUrl)).toHaveLength(
      1 + retryCount,
    );
    expect(onNetworkFailure).not.toHaveBeenCalled();
  });

  it('does not report network failure for repeated HTTP 503 responses', async () => {
    const onNetworkFailure = jest.fn();
    const { client, bodyAttempts } = createClient(
      new ConsoleUpstreamUnavailableError('HTTP 503', 503),
      4,
    );
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createStore().store,
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure,
    });

    await prefetcher.enqueue([target]);
    await jest.advanceTimersByTimeAsync(0);
    for (let failureCount = 1; failureCount <= 4; failureCount += 1) {
      await jest.advanceTimersByTimeAsync(
        serverErrorRetryDelayMs(failureCount),
      );
    }

    expect(bodyAttempts()).toBe(5);
    expect(onNetworkFailure).not.toHaveBeenCalled();
  });
});
