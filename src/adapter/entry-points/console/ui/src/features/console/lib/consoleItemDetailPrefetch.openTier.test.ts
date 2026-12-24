import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';

const OPEN_TIER_PRIORITY = 0;
const ICEBOX_TIER_PRIORITY = 1;
const ITEM_URL = 'https://github.com/acme/repo/issues/1';

const target = (priority: number): ItemDetailPrefetchTarget => ({
  url: ITEM_URL,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: `signature-${priority}`,
  priority,
});

const createClient = (): ConsoleApiClient =>
  ({
    fetchItemBody: async () => 'item body',
    fetchCrossReferences: async () => [],
    fetchComments: async () => [],
    fetchPrFiles: async () => [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () => [],
    fetchIssueState: async () => ({
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: null,
      stateReason: null,
    }),
    fetchPullRequestStatus: async () => ({ state: null, merged: false }),
  }) as unknown as ConsoleApiClient;

const waitForPrefetchToFinish = async (
  prefetcher: ReturnType<typeof createItemDetailPrefetcher>,
): Promise<void> => {
  for (let attempt = 0; attempt < 2000; attempt += 1) {
    if (prefetcher.pendingCount() === 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('prefetch did not finish');
};

const runPrefetch = async (priority: number) => {
  const onMarkdownFetched = jest.fn();
  const onOpenItemMarkdownFetched = jest.fn();
  const prefetcher = createItemDetailPrefetcher({
    client: createClient(),
    signatureStore: { load: () => ({}), save: () => {} },
    hasLocalCopy: async () => false,
    concurrency: 1,
    onNetworkFailure: jest.fn(),
    onMarkdownFetched,
    onOpenItemMarkdownFetched,
  });
  await prefetcher.enqueue([target(priority)]);
  await waitForPrefetchToFinish(prefetcher);
  return { onMarkdownFetched, onOpenItemMarkdownFetched };
};

describe('item detail prefetch reports markdown of open-tier targets to the open-item callback', () => {
  it('calls the open-item callback with the markdown of an open-tier target', async () => {
    const { onMarkdownFetched, onOpenItemMarkdownFetched } =
      await runPrefetch(OPEN_TIER_PRIORITY);

    expect(onMarkdownFetched).toHaveBeenCalledWith(ITEM_URL, ['item body']);
    expect(onOpenItemMarkdownFetched).toHaveBeenCalledWith(ITEM_URL, [
      'item body',
    ]);
  });

  it('does not call the open-item callback for a lower-priority target', async () => {
    const { onMarkdownFetched, onOpenItemMarkdownFetched } =
      await runPrefetch(ICEBOX_TIER_PRIORITY);

    expect(onMarkdownFetched).toHaveBeenCalledWith(ITEM_URL, ['item body']);
    expect(onOpenItemMarkdownFetched).not.toHaveBeenCalled();
  });
});
