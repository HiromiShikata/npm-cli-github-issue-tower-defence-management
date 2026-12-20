import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  type ItemDetailSignatureStore,
} from './consoleItemDetailPrefetch';

const createTarget = (index: number): ItemDetailPrefetchTarget => ({
  url: `https://github.com/acme/repo/issues/${index}`,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: `signature-${index}`,
});

const createClient = (): ConsoleApiClient => ({
  fetchItemBody: async () => '',
  fetchCrossReferences: async () => [],
  fetchComments: async () => [],
  fetchPrFiles: async () => [],
  fetchPrCommits: async () => [],
  fetchRelatedPrs: async () => [],
  fetchIssueState: async () => ({}) as never,
  fetchPullRequestStatus: async () => ({}) as never,
});

const createSignatureStore = (
  initial: Record<string, string>,
): ItemDetailSignatureStore & {
  readonly load: jest.Mock<Record<string, string>, []>;
  readonly save: jest.Mock<void, [Record<string, string>]>;
  readonly data: Record<string, string>;
} => {
  let data = { ...initial };
  const load = jest.fn(() => ({ ...data }));
  const save = jest.fn((signatures: Record<string, string>) => {
    data = { ...signatures };
  });
  return {
    load,
    save,
    get data() {
      return data;
    },
  };
};

const waitForPrefetchToFinish = async (
  prefetcher: ReturnType<typeof createItemDetailPrefetcher>,
): Promise<void> => {
  for (let attempt = 0; attempt < 2000; attempt += 1) {
    if (prefetcher.pendingCount() === 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('prefetch did not finish');
};

describe('createItemDetailPrefetcher large batches', () => {
  it('loads stored signatures only a bounded number of times for unchanged local targets', async () => {
    const targets = Array.from({ length: 900 }, (_unused, index) =>
      createTarget(index),
    );
    const store = createSignatureStore(
      Object.fromEntries(targets.map((item) => [item.url, item.signature])),
    );
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(),
      signatureStore: store,
      hasLocalCopy: async () => true,
      concurrency: 25,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue(targets);

    expect(store.load.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('saves completed target signatures in batches and retains every completed target', async () => {
    const targets = Array.from({ length: 900 }, (_unused, index) =>
      createTarget(index),
    );
    const store = createSignatureStore({});
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(),
      signatureStore: store,
      hasLocalCopy: async () => false,
      concurrency: 25,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue(targets);
    await waitForPrefetchToFinish(prefetcher);

    expect(store.save.mock.calls.length).toBeLessThanOrEqual(
      Math.ceil((900 * 2) / 25) + 2,
    );
    expect(store.data).toEqual(
      Object.fromEntries(
        targets.flatMap((item) => [
          [item.url, item.signature],
          [`essentials:${item.url}`, item.signature],
        ]),
      ),
    );
  });

  it('skips re-reading and re-delivering unchanged local markdown on a later enqueue when no image failed', async () => {
    const targets = [createTarget(1), createTarget(2)];
    const store = createSignatureStore({});
    const readLocalMarkdownSources = jest
      .fn()
      .mockResolvedValue(['stored markdown']);
    const onMarkdownFetched = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(),
      signatureStore: store,
      hasLocalCopy: async () => true,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
      readLocalMarkdownSources,
      onMarkdownFetched,
    });

    await prefetcher.enqueue(targets);
    await waitForPrefetchToFinish(prefetcher);
    readLocalMarkdownSources.mockClear();
    onMarkdownFetched.mockClear();

    await prefetcher.enqueue(targets);

    expect(readLocalMarkdownSources).toHaveBeenCalledTimes(0);
    expect(onMarkdownFetched).toHaveBeenCalledTimes(0);
  });

  it('redelivers unchanged local markdown on the first enqueue of a reloaded page so the protection payload stays complete', async () => {
    const targets = [createTarget(1), createTarget(2)];
    const store = createSignatureStore({});
    const readLocalMarkdownSources = jest
      .fn()
      .mockResolvedValue(['stored markdown']);
    const onMarkdownFetched = jest.fn();
    const createPageLoadPrefetcher = () =>
      createItemDetailPrefetcher({
        client: createClient(),
        signatureStore: store,
        hasLocalCopy: async () => true,
        concurrency: 4,
        onNetworkFailure: jest.fn(),
        readLocalMarkdownSources,
        onMarkdownFetched,
      });
    const prefetcher = createPageLoadPrefetcher();

    await prefetcher.enqueue(targets);
    await waitForPrefetchToFinish(prefetcher);
    readLocalMarkdownSources.mockClear();
    onMarkdownFetched.mockClear();

    await createPageLoadPrefetcher().enqueue(targets);

    expect(readLocalMarkdownSources).toHaveBeenCalledTimes(targets.length);
    expect(onMarkdownFetched).toHaveBeenCalledTimes(targets.length);
  });

  it('retries failed images once per enqueue without re-reading the unchanged markdown', async () => {
    const targets = [createTarget(1), createTarget(2)];
    const store = createSignatureStore({});
    const readLocalMarkdownSources = jest
      .fn()
      .mockResolvedValue(['stored markdown']);
    const onMarkdownFetched = jest.fn();
    const retryFailedImages = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(),
      signatureStore: store,
      hasLocalCopy: async () => true,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
      readLocalMarkdownSources,
      onMarkdownFetched,
      retryFailedImages,
    });

    await prefetcher.enqueue(targets);
    await waitForPrefetchToFinish(prefetcher);
    readLocalMarkdownSources.mockClear();
    onMarkdownFetched.mockClear();
    retryFailedImages.mockClear();

    await prefetcher.enqueue(targets);

    expect(retryFailedImages).toHaveBeenCalledTimes(1);
    expect(readLocalMarkdownSources).toHaveBeenCalledTimes(0);
    expect(onMarkdownFetched).toHaveBeenCalledTimes(0);
  });

  it('yields to at least five macrotasks while enqueueing unchanged targets', async () => {
    jest.useRealTimers();
    let macrotaskCount = 0;
    const scheduleMacrotask = (): void => {
      setTimeout(() => {
        macrotaskCount += 1;
        if (macrotaskCount < 5) scheduleMacrotask();
      }, 0);
    };
    scheduleMacrotask();

    const targets = Array.from({ length: 500 }, (_unused, index) =>
      createTarget(index),
    );
    const store = createSignatureStore(
      Object.fromEntries(targets.map((item) => [item.url, item.signature])),
    );
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(),
      signatureStore: store,
      hasLocalCopy: async () => true,
      concurrency: 25,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue(targets);

    expect(macrotaskCount).toBeGreaterThanOrEqual(5);
  });
});
