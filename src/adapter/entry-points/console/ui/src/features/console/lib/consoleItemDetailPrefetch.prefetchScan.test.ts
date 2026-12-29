import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  type ItemDetailSignatureStore,
} from './consoleItemDetailPrefetch';
import type { ImageUrlMemo } from './consoleImageUrlMemo';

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

const signatureStore: ItemDetailSignatureStore = {
  load: () => ({}),
  save: () => undefined,
};

const target = (url: string, priority?: number): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: url,
  priority,
});

const createMemo = (events: string[]): ImageUrlMemo => ({
  hydrate: jest.fn(async () => {
    events.push('hydrate');
  }),
  imageUrls: jest.fn((markdown: string) => {
    events.push(`parse:${markdown}`);
    return [`url:${markdown}`];
  }),
  persist: jest.fn(async () => {
    events.push('persist');
  }),
});

describe('stored item detail prefetch scanning', () => {
  it('yields between sources and items before delivering each complete item', async () => {
    const events: string[] = [];
    const delivered: Array<[string, string[]]> = [];
    const memo = createMemo(events);
    const yieldIfSliceExhausted = jest.fn(async () => {
      events.push('yield');
    });
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(),
      signatureStore,
      hasLocalCopy: async () => true,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      readLocalMarkdownSources: async (item) => [
        `${item.url}-body`,
        `${item.url}-comment`,
      ],
      onMarkdownFetched: (url, sources) => {
        events.push(`deliver:${url}`);
        delivered.push([url, sources]);
      },
      imageUrlMemo: memo,
      yieldIfSliceExhausted,
    });

    await prefetcher.warmStored([target('item-a'), target('item-b')]);

    expect(events).toEqual([
      'hydrate',
      'parse:item-a-body',
      'yield',
      'parse:item-a-comment',
      'yield',
      'deliver:item-a',
      'yield',
      'parse:item-b-body',
      'yield',
      'parse:item-b-comment',
      'yield',
      'deliver:item-b',
      'persist',
    ]);
    expect(delivered).toEqual([
      ['item-a', ['item-a-body', 'item-a-comment']],
      ['item-b', ['item-b-body', 'item-b-comment']],
    ]);
    expect(yieldIfSliceExhausted).toHaveBeenCalledTimes(5);
  });

  it('shares parsed content between enqueue and stored-image retention across two prefetchers', async () => {
    const markdown =
      '![image](https://github.com/user-attachments/assets/shared)';
    const extract = jest.fn((_body: string): string[] => [
      'https://github.com/user-attachments/assets/shared',
    ]);
    const entries = new Map<string, string[]>();
    const memo: ImageUrlMemo = {
      hydrate: async () => undefined,
      imageUrls: (body: string) => {
        const cached = entries.get(body);
        if (cached !== undefined) return cached;
        const urls = extract(body);
        entries.set(body, urls);
        return urls;
      },
      persist: async () => undefined,
    };
    const build = (): ReturnType<typeof createItemDetailPrefetcher> =>
      createItemDetailPrefetcher({
        client: {
          ...createClient(),
          fetchItemBody: async () => markdown,
        },
        signatureStore,
        hasLocalCopy: async () => false,
        concurrency: 1,
        onNetworkFailure: jest.fn(),
        onMarkdownFetched: jest.fn(),
        readLocalMarkdownSources: async () => [markdown],
        imageUrlMemo: memo,
      });

    await build().enqueue([target('tab-a')]);
    await build().warmStored([target('tab-b')]);

    expect(extract).toHaveBeenCalledTimes(1);
  });

  it('persists during long scans before more than 100 items are delivered', async () => {
    const events: string[] = [];
    let deliveredCount = 0;
    const memo: ImageUrlMemo = {
      hydrate: async () => {
        events.push('hydrate');
      },
      imageUrls: () => [],
      persist: async () => {
        events.push(`persist-after-${deliveredCount}`);
      },
    };
    const targets = Array.from({ length: 201 }, (_value, index) =>
      target(`item-${index}`),
    );
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(),
      signatureStore,
      hasLocalCopy: async () => true,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      readLocalMarkdownSources: async (item) => [`${item.url}-body`],
      onMarkdownFetched: () => {
        deliveredCount += 1;
        events.push(`deliver-${deliveredCount}`);
      },
      imageUrlMemo: memo,
      yieldIfSliceExhausted: async () => undefined,
    });

    await prefetcher.warmStored(targets);

    const persistEvents = events.filter((event) =>
      event.startsWith('persist-after-'),
    );
    const persistCounts = persistEvents.map((event) =>
      Number(event.replace('persist-after-', '')),
    );
    expect(persistCounts.at(-1)).toBe(201);
    expect(
      persistCounts.every(
        (count, index) => count - (persistCounts[index - 1] ?? 0) <= 100,
      ),
    ).toBe(true);
    persistCounts.forEach((count) => {
      expect(events.indexOf(`persist-after-${count}`)).toBeGreaterThan(
        events.indexOf(`deliver-${count}`),
      );
    });
    expect(events.at(-1)).toBe('persist-after-201');
  });
});
