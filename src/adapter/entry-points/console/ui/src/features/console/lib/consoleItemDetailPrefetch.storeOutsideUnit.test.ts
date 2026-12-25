import {
  type ConsoleApiClient,
  storeLocalItemDetailCopies,
} from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  type ItemDetailSignatureStore,
} from './consoleItemDetailPrefetch';

jest.mock('./consoleApi', () => ({
  ...jest.requireActual('./consoleApi'),
  storeLocalItemDetailCopies: jest.fn(),
}));

const mockStoreLocalItemDetailCopies = jest.mocked(storeLocalItemDetailCopies);

const target = (url: string): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: `signature-${url}`,
});

const createSignatureStore = (): ItemDetailSignatureStore => ({
  load: () => ({}),
  save: jest.fn(),
});

const createClient = (started: string[]): ConsoleApiClient => ({
  fetchItemBody: async (url) => {
    started.push(url);
    return `body-${url}`;
  },
  fetchCrossReferences: async () => [],
  fetchComments: async (url) => {
    started.push(`comments-${url}`);
    return [];
  },
  fetchPrFiles: async () => [],
  fetchPrCommits: async () => [],
  fetchRelatedPrs: async () => [],
  fetchIssueState: async () => ({}) as never,
  fetchPullRequestStatus: async () => ({}) as never,
});

const flushMicrotasks = async (): Promise<void> => {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
};

describe('item detail prefetch local store concurrency', () => {
  afterEach(() => {
    mockStoreLocalItemDetailCopies.mockReset();
  });

  it("releases a target's concurrency unit before its local store resolves", async () => {
    mockStoreLocalItemDetailCopies.mockImplementation(
      () => new Promise<void>(() => {}),
    );
    const started: string[] = [];
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(started),
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => false,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([
      target('first'),
      target('second'),
      target('third'),
    ]);
    await flushMicrotasks();

    expect(started).toContain('third');
  });

  it('warns and abandons a target when its local store fails', async () => {
    mockStoreLocalItemDetailCopies.mockRejectedValue(new Error('store failed'));
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const prefetcher = createItemDetailPrefetcher({
      client: createClient([]),
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([target('failed-store')]);
    for (let index = 0; index < 20; index += 1) await Promise.resolve();

    expect(warning).toHaveBeenCalledWith(
      'Failed to prefetch the detail of failed-store; the previous copy is kept:',
      expect.any(Error),
    );
    expect(prefetcher.pendingCount()).toBe(0);
    warning.mockRestore();
  });
});
