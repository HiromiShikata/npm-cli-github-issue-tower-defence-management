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

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const flushAll = async (): Promise<void> => {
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
      await flushAll();

      expect(bodyAttempts()).toBe(2);
      expect(signatures()[target.url]).toBe(target.signature);
    },
  );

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
