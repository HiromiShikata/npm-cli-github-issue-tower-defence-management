import type { ConsoleComment } from '../logic/types';
import {
  type ConsoleApiClient,
  createConsoleLocalCopyReaders,
} from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailSignatureStore,
} from './consoleItemDetailPrefetch';

class StoredResponse {
  private readonly payload: string;

  constructor(payload: string) {
    this.payload = payload;
  }

  async json(): Promise<unknown> {
    return JSON.parse(this.payload);
  }
}

test('reads comments from the stored copy after item detail prefetch', async () => {
  const entries = new Map<string, StoredResponse>();
  const cache = {
    match: async (url: string) => entries.get(url),
    put: async (url: string, response: StoredResponse) => {
      entries.set(url, response);
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    value: { open: async () => cache },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'Response', {
    value: StoredResponse,
    configurable: true,
  });

  const comments: ConsoleComment[] = [
    {
      id: 7,
      author: 'fixture',
      body: 'stored comment',
      createdAt: '2026-12-24T00:00:00Z',
    },
  ];
  const client: ConsoleApiClient = {
    fetchItemBody: async () => 'stored body',
    fetchComments: async () => comments,
    fetchCrossReferences: async () => [],
    fetchPrFiles: async () => [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () => [],
    fetchIssueState: async () => ({}) as never,
    fetchPullRequestStatus: async () => ({}) as never,
  };
  const signatures: ItemDetailSignatureStore = {
    load: () => ({}),
    save: () => undefined,
  };
  const prefetcher = createItemDetailPrefetcher({
    client,
    signatureStore: signatures,
    hasLocalCopy: async () => false,
    concurrency: 1,
    onNetworkFailure: () => undefined,
  });
  const itemUrl = 'https://github.com/example/repository/issues/7';

  try {
    await prefetcher.enqueue([
      {
        url: itemUrl,
        isPr: false,
        loadsRelatedPullRequests: false,
        signature: 'signature-1',
      },
    ]);
    while (prefetcher.pendingCount() > 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    await expect(
      createConsoleLocalCopyReaders().readComments(itemUrl),
    ).resolves.toEqual(comments);
  } finally {
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'Response');
  }
});
