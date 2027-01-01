import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';

const PRIORITY_OPEN = 0;
const PRIORITY_ICEBOX = 1;

const urlOf = (number: number): string =>
  `https://example.test/items/${number}`;

const targetOf = (
  number: number,
  overrides: Partial<ItemDetailPrefetchTarget> = {},
): ItemDetailPrefetchTarget => ({
  url: urlOf(number),
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: `sig-${number}`,
  priority: PRIORITY_OPEN,
  ...overrides,
});

const withProjectItemId = (
  target: ItemDetailPrefetchTarget,
  projectItemId: string,
): ItemDetailPrefetchTarget => Object.assign({}, target, { projectItemId });

const settle = async (): Promise<void> => {
  for (let tick = 0; tick < 50; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/** Holds the item body of every URL in `gatedUrls` until `release` is called. */
const createClient = (gatedUrls: Set<string>) => {
  const releases = new Map<string, () => void>();
  const fetchItemBody = jest.fn((url: string): Promise<string> =>
    gatedUrls.has(url)
      ? new Promise<string>((resolve) => {
          releases.set(url, () => resolve('body'));
        })
      : Promise.resolve('body'),
  );
  const client = {
    fetchItemBody,
    fetchComments: jest.fn().mockResolvedValue([]),
    fetchCrossReferences: jest.fn().mockResolvedValue([]),
    fetchPrFiles: jest.fn().mockResolvedValue([]),
    fetchPrCommits: jest.fn().mockResolvedValue([]),
    fetchRelatedPrs: jest.fn().mockResolvedValue([]),
    fetchIssueState: jest.fn().mockResolvedValue({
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
  return {
    client,
    fetchItemBody,
    release: (url: string): void => releases.get(url)?.(),
  };
};

const createPrefetcher = (
  client: ConsoleApiClient,
  extra: { takeSyncDeliveredDetail?: (projectItemId: string) => boolean } = {},
) => {
  const options = {
    client,
    signatureStore: { load: () => ({}), save: jest.fn() },
    hasLocalCopy: async () => false,
    concurrency: 1,
    onNetworkFailure: jest.fn(),
    ...extra,
  };
  return createItemDetailPrefetcher(options);
};

const fetchedUrls = (fetchItemBody: jest.Mock): string[] =>
  fetchItemBody.mock.calls.map(([url]) => url as string);

describe('createItemDetailPrefetcher updates to waiting and in-flight items', () => {
  it('replaces a waiting item with its latest marker and fetches it ahead of the other waiting items', async () => {
    const { client, fetchItemBody, release } = createClient(
      new Set([urlOf(1)]),
    );
    const prefetcher = createPrefetcher(client);

    await prefetcher.enqueue([
      targetOf(1),
      targetOf(2, { priority: PRIORITY_ICEBOX, signature: 'old-2' }),
      targetOf(3),
    ]);
    await settle();
    await prefetcher.enqueue([
      targetOf(2, { priority: PRIORITY_OPEN, signature: 'new-2' }),
    ]);
    release(urlOf(1));
    await settle();

    expect(fetchedUrls(fetchItemBody)).toEqual([urlOf(1), urlOf(2), urlOf(3)]);
  });

  it('fetches an item again after it finishes when it was updated while in flight', async () => {
    const { client, fetchItemBody, release } = createClient(
      new Set([urlOf(1)]),
    );
    const prefetcher = createPrefetcher(client);

    await prefetcher.enqueue([targetOf(1, { signature: 'old-1' })]);
    await settle();
    await prefetcher.enqueue([targetOf(1, { signature: 'new-1' })]);
    release(urlOf(1));
    await settle();

    expect(fetchedUrls(fetchItemBody)).toEqual([urlOf(1), urlOf(1)]);
  });

  it.each([
    {
      name: 'a detail the sync did not deliver is fetched',
      delivered: false,
      expectedFetches: 1,
    },
    {
      name: 'a detail the sync delivered is not fetched one by one',
      delivered: true,
      expectedFetches: 0,
    },
  ])('$name', async ({ delivered, expectedFetches }) => {
    const { client, fetchItemBody } = createClient(new Set());
    const prefetcher = createPrefetcher(client, {
      takeSyncDeliveredDetail: () => delivered,
    });

    await prefetcher.enqueue([withProjectItemId(targetOf(1), 'PVTI_1')]);
    await settle();

    expect(fetchItemBody).toHaveBeenCalledTimes(expectedFetches);
  });
});
