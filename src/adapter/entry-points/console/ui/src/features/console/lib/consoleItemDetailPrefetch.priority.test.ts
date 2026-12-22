import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  itemDetailTargetsFromListPayload,
} from './consoleItemDetailPrefetch';

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const flushAll = async (): Promise<void> => {
  for (let index = 0; index < 50; index += 1) await tick();
};

const createSignatureStore = () => ({
  load: () => ({}),
  save: () => undefined,
});

const createClient = (
  bodyCalls: string[],
  waitForFirstBody: Promise<void> | null = null,
) => {
  let bodyCallCount = 0;
  const client: ConsoleApiClient = {
    fetchItemBody: async (url) => {
      bodyCalls.push(url);
      bodyCallCount += 1;
      if (bodyCallCount === 1 && waitForFirstBody !== null) {
        await waitForFirstBody;
      }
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

const item = (
  number: number,
  status: 'Done' | 'Icebox' | 'Todo',
  isClosed = status === 'Done',
) => ({
  url: `https://example.invalid/issues/${number}`,
  status,
  isClosed,
});

const runPrefetch = async (
  items: ReturnType<typeof item>[],
  laterItems: ReturnType<typeof item>[] = [],
): Promise<string[]> => {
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

  await prefetcher.enqueue(itemDetailTargetsFromListPayload({ items }));
  await tick();
  if (laterItems.length > 0) {
    await prefetcher.enqueue(
      itemDetailTargetsFromListPayload({ items: laterItems }),
    );
  }
  releaseFirstBody();
  await flushAll();
  return bodyCalls;
};

describe('priority-aware item detail prefetch', () => {
  it.each([
    {
      name: 'alternates Icebox and Done after open items',
      items: [
        item(1, 'Done'),
        item(2, 'Icebox', false),
        item(3, 'Todo', false),
        item(4, 'Done'),
        item(5, 'Todo', false),
        item(6, 'Icebox', false),
        item(7, 'Done'),
        item(8, 'Done'),
      ],
      expectedNumbers: [3, 5, 2, 1, 6, 4, 7, 8],
    },
  ])('$name', async ({ items, expectedNumbers }) => {
    const bodyCalls = await runPrefetch(items);
    expect(bodyCalls).toEqual(
      expectedNumbers.map(
        (number) => `https://example.invalid/issues/${number}`,
      ),
    );
  });

  it('lets a later-enqueued open item overtake queued Icebox and Done items', async () => {
    const bodyCalls = await runPrefetch(
      [item(1, 'Todo', false), item(2, 'Icebox', false), item(3, 'Done')],
      [item(4, 'Todo', false)],
    );

    expect(bodyCalls).toEqual([
      'https://example.invalid/issues/1',
      'https://example.invalid/issues/4',
      'https://example.invalid/issues/2',
      'https://example.invalid/issues/3',
    ]);
  });
});
