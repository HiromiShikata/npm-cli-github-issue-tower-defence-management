import type { ConsoleComment } from '../logic/types';
import type { ConsoleApiClient } from './consoleApi';
import {
  storeLocalItemDetailCopies,
} from './consoleApi';
import {
  readConsoleItemDetailMemory,
} from './consoleItemDetailMemory';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';

class StoredResponse {
  constructor(private readonly value: unknown) {}

  async json(): Promise<unknown> {
    return this.value;
  }
}

const item = (number: number): ItemDetailPrefetchTarget => ({
  url: `https://github.com/example/repository/issues/${number}`,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: `stored-${number}`,
});

const comment = (number: number): ConsoleComment => ({
  id: number,
  author: 'agent',
  body: `comment body ${number}`,
  createdAt: `2026-12-20T00:00:0${number}.000Z`,
});

describe('item detail prefetch memory hydration', () => {
  const originalCaches = globalThis.caches;

  afterEach(() => {
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: originalCaches,
    });
  });

  it('hydrates body and comments from stored copies for every prefetched item before enqueue resolves', async () => {
    const storedResponses = new Map<string, StoredResponse>();
    const cache = {
      match: async (key: string) => storedResponses.get(key),
      put: async (key: string, response: StoredResponse) => {
        storedResponses.set(key, response);
      },
    };
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: { open: async () => cache },
    });

    const targets = [item(61), item(62)];
    for (const target of targets) {
      await storeLocalItemDetailCopies(
        target.url,
        `body ${target.url}`,
        [comment(Number(target.url.split('/').pop()))],
      );
    }

    const client = {
      fetchItemBody: async () => 'network body',
      fetchComments: async () => [],
      fetchCrossReferences: async () => [],
      fetchPrFiles: async () => [],
      fetchPrCommits: async () => [],
      fetchRelatedPrs: async () => [],
      fetchIssueState: async () => ({}) as never,
      fetchPullRequestStatus: async () => ({}) as never,
    } as unknown as ConsoleApiClient;
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: {
        load: () =>
          Object.fromEntries(
            targets.map((target) => [
              `essentials:${target.url}`,
              target.signature,
            ]),
          ),
        save: () => undefined,
      },
      hasLocalCopy: async () => true,
      hasLocalEssentialsCopy: async () => true,
      readLocalMarkdownSources: async (target) => [
        `body ${target.url}`,
        `comment body ${target.url.split('/').pop()}`,
      ],
      onMarkdownFetched: () => undefined,
      concurrency: 4,
      onNetworkFailure: () => undefined,
    });

    await prefetcher.enqueue(targets);

    for (const target of targets) {
      expect(readConsoleItemDetailMemory(target.url)).toEqual({
        body: `body ${target.url}`,
        comments: [comment(Number(target.url.split('/').pop()))],
      });
    }
  });
});
