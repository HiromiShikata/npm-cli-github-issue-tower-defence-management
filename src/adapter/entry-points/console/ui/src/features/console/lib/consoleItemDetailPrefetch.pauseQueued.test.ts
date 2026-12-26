import { type ConsoleApiClient } from './consoleApi';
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
  it('pause with no active work keeps the count at zero and resume runs queued targets', async () => {
    const calls: string[] = [];
    const prefetcher = createItemDetailPrefetcher({
      client: client(async () => {
        calls.push('body');
        return 'body';
      }),
      signatureStore: { load: () => ({}), save: jest.fn() },
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });
    prefetcher.pause();
    expect(prefetcher.pendingCount()).toBe(0);
    await prefetcher.enqueue([target('queued')]);
    expect(prefetcher.pendingCount()).toBe(1);
    prefetcher.resume();
    await flush();
    expect(calls).toEqual(['body']);
    expect(prefetcher.pendingCount()).toBe(0);
  });
});
