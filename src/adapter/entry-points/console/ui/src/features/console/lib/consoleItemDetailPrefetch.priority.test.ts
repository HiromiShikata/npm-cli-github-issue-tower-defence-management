import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  itemDetailTargetsFromListPayload,
} from './consoleItemDetailPrefetch';

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const createSignatureStore = () => ({
  load: () => ({}),
  save: () => undefined,
});

const createClient = (bodyCalls: string[], waitForFirstBody: Promise<void>) => {
  let bodyCallCount = 0;
  const client: ConsoleApiClient = {
    fetchItemBody: async (url) => {
      bodyCalls.push(url);
      bodyCallCount += 1;
      if (bodyCallCount === 1) await waitForFirstBody;
      return '';
    },
    fetchComments: async () => [],
    fetchCrossReferences: async () => [],
    fetchPrFiles: async () => [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () => [],
    fetchIssueState: async () => ({}) as never,
    fetchPullRequestStatus: async () => ({}) as never,
  };
  return client;
};

const listPayload = {
  items: [
    { url: 'https://example.invalid/issues/1', status: 'Done', isClosed: true },
    {
      url: 'https://example.invalid/issues/2',
      status: 'Icebox',
      isClosed: false,
    },
    {
      url: 'https://example.invalid/issues/3',
      status: 'Todo',
      isClosed: false,
    },
    { url: 'https://example.invalid/issues/4', status: 'Done', isClosed: true },
    {
      url: 'https://example.invalid/issues/5',
      status: 'Todo',
      isClosed: false,
    },
    {
      url: 'https://example.invalid/issues/6',
      status: 'Icebox',
      isClosed: false,
    },
  ],
};

const targetUrls = itemDetailTargetsFromListPayload(listPayload).map(
  (target) => target.url,
);

const expectedBodyOrder = [
  'https://example.invalid/issues/3',
  'https://example.invalid/issues/5',
  'https://example.invalid/issues/7',
  'https://example.invalid/issues/2',
  'https://example.invalid/issues/6',
  'https://example.invalid/issues/1',
  'https://example.invalid/issues/4',
];

describe('priority-aware item detail prefetch', () => {
  const cases = [
    {
      name: 'prioritizes actionable items and lets a later actionable item overtake queued fillers',
      expectedBodyOrder,
    },
  ];

  it.each(cases)('$name', async ({ expectedBodyOrder: expectedOrder }) => {
    expect(targetUrls).toEqual([
      'https://example.invalid/issues/1',
      'https://example.invalid/issues/2',
      'https://example.invalid/issues/3',
      'https://example.invalid/issues/4',
      'https://example.invalid/issues/5',
      'https://example.invalid/issues/6',
    ]);

    let releaseFirstBody: () => void = () => undefined;
    const firstBodyReleased = new Promise<void>((resolve) => {
      releaseFirstBody = resolve;
    });
    const bodyCalls: string[] = [];
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(bodyCalls, firstBodyReleased),
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: () => undefined,
    });

    await prefetcher.enqueue(itemDetailTargetsFromListPayload(listPayload));
    await tick();
    await prefetcher.enqueue(
      itemDetailTargetsFromListPayload({
        items: [
          {
            url: 'https://example.invalid/issues/7',
            status: 'Todo',
            isClosed: false,
          },
        ],
      }),
    );
    releaseFirstBody();
    for (let index = 0; index < 50; index += 1) await tick();

    expect(bodyCalls).toEqual([...expectedOrder]);
  });
});
