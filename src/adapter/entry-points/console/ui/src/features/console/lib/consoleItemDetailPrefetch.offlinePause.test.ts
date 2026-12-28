import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';

const target = (url: string): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: url,
});

describe('console item detail prefetch offline pause', () => {
  it('keeps the offline pause until it is resumed', async () => {
    let releaseBody!: () => void;
    const body = new Promise<string>((resolve) => {
      releaseBody = () => resolve('body');
    });
    const fetchedUrls: string[] = [];
    const prefetcher = createItemDetailPrefetcher({
      client: {
        fetchItemBody: async (url) => {
          fetchedUrls.push(url);
          return body;
        },
        fetchCrossReferences: async () => [],
        fetchComments: async () => [],
        fetchPrFiles: async () => [],
        fetchPrCommits: async () => [],
        fetchRelatedPrs: async () => [],
        fetchIssueState: async () => ({}) as never,
        fetchPullRequestStatus: async () => ({}) as never,
      },
      signatureStore: { load: () => ({}), save: jest.fn() },
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });

    prefetcher.pause();
    await prefetcher.enqueue([target('row-item')]);
    expect(fetchedUrls).toEqual([]);
    prefetcher.resume();
    await Promise.resolve();
    expect(fetchedUrls).toEqual(['row-item']);

    prefetcher.resumeAfterNetworkFailure();
    releaseBody();
    await prefetcher.enqueue([]);
    expect(fetchedUrls).toEqual(['row-item']);
  });
});
