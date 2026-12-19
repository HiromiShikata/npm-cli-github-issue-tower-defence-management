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

const createSignatureStore = (
  initial: Record<string, string> = {},
): ItemDetailSignatureStore => {
  const holder = { data: { ...initial } };
  return {
    load: () => ({ ...holder.data }),
    save: (signatures) => {
      holder.data = { ...signatures };
    },
  };
};

const createRecordingClient = (
  body = '',
): {
  client: ConsoleApiClient;
  calledMethods: () => string[];
} => {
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

const target = (
  url: string,
  signature: string,
): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature,
});

describe('createItemDetailPrefetcher current behaviour', () => {
  it('reads the markdown of a new item once on the first enqueue and forwards it to onMarkdownFetched', async () => {
    const { client, calledMethods } = createRecordingClient('body markdown');
    const onMarkdownFetched = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => true,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
      onMarkdownFetched,
    });

    await prefetcher.enqueue([target('u-new', 'sig-1')]);
    await flushAll();

    expect(
      calledMethods().filter((method) => method === 'fetchItemBody'),
    ).toEqual(['fetchItemBody']);
    expect(onMarkdownFetched).toHaveBeenCalledTimes(1);
    expect(onMarkdownFetched).toHaveBeenCalledWith(
      'u-new',
      expect.arrayContaining(['body markdown']),
    );
  });

  it.each([
    {
      name: 're-reads an item whose signature changed since the last run',
      storedSignature: 'sig-old',
      enqueuedSignature: 'sig-new',
      expectsBodyFetch: true,
    },
    {
      name: 'does not re-read an item whose signature is still the stored one',
      storedSignature: 'sig-same',
      enqueuedSignature: 'sig-same',
      expectsBodyFetch: false,
    },
  ])(
    '$name',
    async ({ storedSignature, enqueuedSignature, expectsBodyFetch }) => {
      const { client, calledMethods } = createRecordingClient();
      const prefetcher = createItemDetailPrefetcher({
        client,
        signatureStore: createSignatureStore({ 'u-item': storedSignature }),
        hasLocalCopy: async () => true,
        concurrency: 1,
        onNetworkFailure: jest.fn(),
      });

      await prefetcher.enqueue([target('u-item', enqueuedSignature)]);
      await flushAll();

      expect(calledMethods().includes('fetchItemBody')).toBe(expectsBodyFetch);
    },
  );
});
