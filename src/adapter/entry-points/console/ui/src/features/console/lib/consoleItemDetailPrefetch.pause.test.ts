import { storeLocalItemDetailCopies, type ConsoleApiClient } from './consoleApi';
import { createItemDetailPrefetcher, type ItemDetailPrefetchTarget } from './consoleItemDetailPrefetch';

jest.mock('./consoleApi', () => ({ ...jest.requireActual('./consoleApi'), storeLocalItemDetailCopies: jest.fn() }));

const target = (url: string): ItemDetailPrefetchTarget => ({ url, isPr: false, loadsRelatedPullRequests: false, signature: url });
const client = (body: () => Promise<string>): ConsoleApiClient => ({
  fetchItemBody: body,
  fetchCrossReferences: async () => [],
  fetchComments: async () => [],
  fetchPrFiles: async () => [],
  fetchPrCommits: async () => [],
  fetchRelatedPrs: async () => [],
  fetchIssueState: async () => ({}) as never,
  fetchPullRequestStatus: async () => ({}) as never,
});
const flush = async (): Promise<void> => {
  for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
};

describe('console item detail prefetch pause behavior', () => {
  afterEach(() => jest.mocked(storeLocalItemDetailCopies).mockReset());

  it('pausing preserves queued work and resume processes every queued target', async () => {
    let releaseBody!: () => void;
    let releaseStore!: () => void;
    const body = new Promise<string>((resolve) => { releaseBody = () => resolve('body'); });
    jest.mocked(storeLocalItemDetailCopies).mockImplementation(() => new Promise<void>((resolve) => { releaseStore = resolve; }));
    const prefetcher = createItemDetailPrefetcher({
      client: client(async () => body),
      signatureStore: { load: () => ({}), save: jest.fn() },
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });
    await prefetcher.enqueue([target('one'), target('two')]);
    releaseBody();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flush();
    prefetcher.pause();
    expect(prefetcher.pendingCount()).toBeGreaterThanOrEqual(0);
    expect(jest.mocked(storeLocalItemDetailCopies)).toHaveBeenCalledTimes(1);
    releaseStore();
    prefetcher.resume();
    await prefetcher.enqueue([]);
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    expect(prefetcher.pendingCount()).toBe(0);
  });
});
