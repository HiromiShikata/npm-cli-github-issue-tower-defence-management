import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';

const target: ItemDetailPrefetchTarget = {
  url: 'https://example.test/items/1',
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: 'signature',
};

describe('createItemDetailPrefetcher concurrent enqueue', () => {
  it('reserves an item before concurrent callers can schedule it twice', async () => {
    const fetchItemBody = jest.fn().mockResolvedValue('body');
    const client = {
      fetchItemBody,
      fetchComments: jest.fn().mockResolvedValue([]),
      fetchCrossReferences: jest.fn().mockResolvedValue([]),
      fetchPrFiles: jest.fn().mockResolvedValue([]),
      fetchPrCommits: jest.fn().mockResolvedValue([]),
      fetchRelatedPrs: jest.fn().mockResolvedValue([]),
      fetchIssueState: jest
        .fn()
        .mockResolvedValue({
          state: 'open',
          merged: false,
          isPullRequest: false,
          title: null,
          stateReason: null,
        }),
      fetchPullRequestStatus: jest
        .fn()
        .mockResolvedValue({ state: null, merged: false }),
    } as unknown as ConsoleApiClient;
    const hasLocalCopy = jest.fn(
      () =>
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
    );
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: { load: () => ({}), save: jest.fn() },
      hasLocalCopy,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });
    await Promise.all([
      prefetcher.enqueue([target]),
      prefetcher.enqueue([target]),
    ]);
    for (let tick = 0; tick < 10; tick += 1)
      await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchItemBody).toHaveBeenCalledTimes(1);
  });
});
