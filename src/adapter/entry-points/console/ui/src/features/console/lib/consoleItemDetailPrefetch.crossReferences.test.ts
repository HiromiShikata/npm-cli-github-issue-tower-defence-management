jest.mock('./consoleImagePrefetch', () => ({
  sharedConsoleImagePrefetcher: {
    enqueue: jest.fn(),
    isIdle: jest.fn(() => false),
    mayStartVideoPrefetch: jest.fn(() => false),
    retryNetworkFailed: jest.fn(),
    whenIdle: jest.fn(),
    whenVideoPrefetchMayStart: jest.fn(() => Promise.resolve()),
  },
  sharedConsoleImageUrlMemo: {
    imageUrls: jest.fn(() => []),
  },
}));

jest.mock('./consoleApi', () => ({
  CONSOLE_SERVER_REACHABLE_EVENT: 'console-server-reachable',
  ConsoleNetworkError: class ConsoleNetworkError extends Error {},
  ConsoleUpstreamUnavailableError: class ConsoleUpstreamUnavailableError extends Error {},
  createConsoleApiClient: jest.fn(),
  hasLocalItemDetailCopy: jest.fn(async () => false),
  hasLocalItemEssentialsCopy: jest.fn(async () => false),
  readLocalItemDetailCopies: jest.fn(async () => null),
  readLocalItemMarkdownSources: jest.fn(async () => null),
  storeLocalItemDetailCopies: jest.fn(async () => undefined),
}));

import { type ConsoleApiClient, ConsoleNetworkError } from './consoleApi';
import { sharedConsoleImagePrefetcher } from './consoleImagePrefetch';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
  type ItemDetailSignatureStore,
} from './consoleItemDetailPrefetch';

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const target = (url: string): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: url,
});

const createSignatureStore = (): ItemDetailSignatureStore => ({
  load: () => ({}),
  save: jest.fn(),
});

const createClient = (
  issueStateUrls: string[],
  crossReference: () => Promise<unknown[]>,
): ConsoleApiClient =>
  ({
    fetchItemBody: async () => 'body',
    fetchComments: async () => [],
    fetchIssueState: async (url: string) => {
      issueStateUrls.push(url);
      return {} as never;
    },
    fetchCrossReferences: crossReference,
    fetchPrFiles: async () => [],
    fetchPrCommits: async () => [],
    fetchPullRequestStatus: async () => ({}) as never,
    fetchRelatedPrs: async () => [],
  }) as unknown as ConsoleApiClient;

describe('background cross-reference prefetches', () => {
  let releaseImagesIdle: () => void;
  let imagesAreIdle = false;

  beforeEach(() => {
    imagesAreIdle = false;
    releaseImagesIdle = () => {
      imagesAreIdle = true;
    };
    (sharedConsoleImagePrefetcher.whenIdle as jest.Mock).mockImplementation(
      () =>
        imagesAreIdle
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              releaseImagesIdle = () => {
                imagesAreIdle = true;
                resolve();
              };
            }),
    );
  });

  it('does not occupy the detail scheduler while waiting for image storage', async () => {
    const issueStateUrls: string[] = [];
    const crossReferences = jest.fn(async () => []);
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(issueStateUrls, crossReferences),
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    });

    await prefetcher.enqueue([target('first'), target('second')]);
    for (let index = 0; index < 20 && issueStateUrls.length < 2; index += 1) {
      await tick();
    }

    expect(issueStateUrls).toEqual(['first', 'second']);
    expect(crossReferences).not.toHaveBeenCalled();

    releaseImagesIdle();
    for (
      let index = 0;
      index < 20 && crossReferences.mock.calls.length < 2;
      index += 1
    ) {
      await tick();
    }

    expect(crossReferences).toHaveBeenCalledTimes(2);
  });

  it('handles an unreachable cross-reference request without an unhandled rejection', async () => {
    const issueStateUrls: string[] = [];
    const onNetworkFailure = jest.fn();
    const prefetcher = createItemDetailPrefetcher({
      client: createClient(issueStateUrls, async () => {
        throw new ConsoleNetworkError('offline');
      }),
      signatureStore: createSignatureStore(),
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure,
    });

    await prefetcher.enqueue([target('unreachable')]);
    for (let index = 0; index < 20 && issueStateUrls.length < 1; index += 1) {
      await tick();
    }
    releaseImagesIdle();
    await tick();
    await tick();

    expect(onNetworkFailure).toHaveBeenCalledTimes(1);
  });
});
