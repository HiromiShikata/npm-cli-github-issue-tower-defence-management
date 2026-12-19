import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  type ItemDetailSignatureStore,
} from './consoleItemDetailPrefetch';

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const flushAll = async (): Promise<void> => {
  for (let index = 0; index < 50; index += 1) {
    await tick();
  }
};

const createSignatureStore = (): ItemDetailSignatureStore => {
  const holder: { data: Record<string, string> } = { data: {} };
  return {
    load: () => ({ ...holder.data }),
    save: (signatures) => {
      holder.data = { ...signatures };
    },
  };
};

const createRecordingClient = (
  body: string,
): { client: ConsoleApiClient; calledMethods: () => string[] } => {
  const methods: string[] = [];
  const record = (method: string): void => {
    methods.push(method);
  };
  const client: ConsoleApiClient = {
    fetchItemBody: async () => {
      record('fetchItemBody');
      return body;
    },
    fetchCrossReferences: async () => {
      record('fetchCrossReferences');
      return [];
    },
    fetchComments: async () => {
      record('fetchComments');
      return [];
    },
    fetchPrFiles: async () => {
      record('fetchPrFiles');
      return [];
    },
    fetchPrCommits: async () => {
      record('fetchPrCommits');
      return [];
    },
    fetchRelatedPrs: async () => {
      record('fetchRelatedPrs');
      return [];
    },
    fetchIssueState: async () => {
      record('fetchIssueState');
      return {} as never;
    },
    fetchPullRequestStatus: async () => {
      record('fetchPullRequestStatus');
      return {} as never;
    },
  };
  return { client, calledMethods: () => [...methods] };
};

const target = (url: string, signature: string): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature,
});

describe('createItemDetailPrefetcher skips unchanged items on a later refresh', () => {
  it.each([
    { name: 'an item with a local copy', hasLocalCopy: true },
    { name: 'an item without a local copy', hasLocalCopy: false },
  ])(
    'does not re-read the markdown or re-scan the images of $name when its signature is unchanged',
    async ({ hasLocalCopy }) => {
      const { client, calledMethods } = createRecordingClient('body markdown');
      const readLocalMarkdownSources = jest
        .fn()
        .mockResolvedValue(['stored body']);
      const onMarkdownFetched = jest.fn();
      const prefetcher = createItemDetailPrefetcher({
        client,
        signatureStore: createSignatureStore(),
        hasLocalCopy: async () => hasLocalCopy,
        concurrency: 1,
        onNetworkFailure: jest.fn(),
        readLocalMarkdownSources,
        onMarkdownFetched,
      });

      await prefetcher.enqueue([target('u-same', 'sig-1')]);
      await flushAll();
      const requestsAfterFirstEnqueue = calledMethods().length;
      const readsAfterFirstEnqueue = readLocalMarkdownSources.mock.calls.length;
      const forwardedAfterFirstEnqueue = onMarkdownFetched.mock.calls.length;

      await prefetcher.enqueue([target('u-same', 'sig-1')]);
      await flushAll();

      expect(readLocalMarkdownSources).toHaveBeenCalledTimes(
        readsAfterFirstEnqueue,
      );
      expect(onMarkdownFetched).toHaveBeenCalledTimes(
        forwardedAfterFirstEnqueue,
      );
      expect(calledMethods()).toHaveLength(requestsAfterFirstEnqueue);
    },
  );
});

describe('createItemDetailPrefetcher after a page reload', () => {
  it('re-delivers the stored markdown sources once per page load so the image protection payload stays complete, then skips the item on later refreshes', async () => {
    const signatureStore = createSignatureStore();
    const build = () => {
      const { client } = createRecordingClient('body markdown');
      const readLocalMarkdownSources = jest
        .fn()
        .mockResolvedValue(['stored body']);
      const onMarkdownFetched = jest.fn();
      const prefetcher = createItemDetailPrefetcher({
        client,
        signatureStore,
        hasLocalCopy: async () => true,
        concurrency: 1,
        onNetworkFailure: jest.fn(),
        readLocalMarkdownSources,
        onMarkdownFetched,
      });
      return { prefetcher, readLocalMarkdownSources, onMarkdownFetched };
    };

    const firstPage = build();
    await firstPage.prefetcher.enqueue([target('u-reload', 'sig-1')]);
    await flushAll();

    const secondPage = build();
    await secondPage.prefetcher.enqueue([target('u-reload', 'sig-1')]);
    await flushAll();
    expect(secondPage.onMarkdownFetched).toHaveBeenCalledTimes(1);
    expect(secondPage.onMarkdownFetched).toHaveBeenCalledWith('u-reload', [
      'stored body',
    ]);

    await secondPage.prefetcher.enqueue([target('u-reload', 'sig-1')]);
    await flushAll();
    expect(secondPage.readLocalMarkdownSources).toHaveBeenCalledTimes(1);
    expect(secondPage.onMarkdownFetched).toHaveBeenCalledTimes(1);
  });
});
