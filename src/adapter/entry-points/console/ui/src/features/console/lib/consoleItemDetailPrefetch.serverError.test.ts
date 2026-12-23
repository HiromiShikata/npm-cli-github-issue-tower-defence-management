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
    for (const delay of [1000, 2000, 4000, 8000]) {
      await jest.advanceTimersByTimeAsync(delay);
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
});
