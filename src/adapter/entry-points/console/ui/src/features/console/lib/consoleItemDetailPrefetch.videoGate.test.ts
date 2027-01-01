jest.mock('./consoleImagePrefetch', () => ({
  extractProxyableImageUrlsFromMarkdown: jest.fn(() => []),
  sharedConsoleImagePrefetcher: {
    enqueue: jest.fn(),
    isIdle: jest.fn(() => true),
    mayStartVideoPrefetch: jest.fn(() => false),
    retryNetworkFailed: jest.fn(),
    whenIdle: jest.fn(() => Promise.resolve()),
    whenVideoPrefetchMayStart: jest.fn(() => Promise.resolve()),
  },
}));

jest.mock('./consoleVideoPrefetch', () => ({
  RETAINED_STORED_VIDEO_LIMIT: 8,
  prefetchAttachmentVideos: jest.fn(() => Promise.resolve()),
  retainStoredVideo: jest.fn(),
}));

jest.mock('./consoleApi', () => ({
  CONSOLE_SERVER_REACHABLE_EVENT: 'console-server-reachable',
  ConsoleNetworkError: class ConsoleNetworkError extends Error {},
  ConsoleUpstreamUnavailableError: class ConsoleUpstreamUnavailableError extends Error {},
  createConsoleApiClient: jest.fn(() => ({
    fetchComments: jest.fn(async () => []),
    fetchItemBody: jest.fn(
      async () => '![image](https://github.com/user-attachments/assets/image)',
    ),
    fetchIssueState: jest.fn(async () => ({})),
    fetchPrCommits: jest.fn(async () => []),
    fetchPrFiles: jest.fn(async () => []),
    fetchPullRequestStatus: jest.fn(async () => ({})),
    fetchRelatedPrs: jest.fn(async () => []),
  })),
  hasLocalItemDetailCopy: jest.fn(async () => false),
  hasLocalItemEssentialsCopy: jest.fn(async () => false),
  readLocalItemDetailCopies: jest.fn(async () => null),
  readLocalItemMarkdownSources: jest.fn(async () => null),
  storeFetchedItemDetailCopies: jest.fn(async () => undefined),
}));

import { sharedConsoleImagePrefetcher } from './consoleImagePrefetch';
import { storeFetchedItemDetailCopies } from './consoleApi';
import { enqueueConsoleItemDetailPrefetch } from './consoleItemDetailPrefetch';
import { prefetchAttachmentVideos } from './consoleVideoPrefetch';

const flushMicrotasks = async (): Promise<void> => {
  for (let step = 0; step < 50; step += 1) await Promise.resolve();
};

describe('shared item detail prefetch video gate wiring', () => {
  it('passes task-specific image gate functions to attachment video prefetch', async () => {
    const itemUrl = 'https://github.com/owner/repo/issues/1';
    enqueueConsoleItemDetailPrefetch(
      { items: [{ url: itemUrl, number: 1, title: 'Issue', isPr: false }] },
      'workflow-blocker',
    );
    await flushMicrotasks();

    expect(storeFetchedItemDetailCopies).toHaveBeenCalledWith(
      itemUrl,
      '![image](https://github.com/user-attachments/assets/image)',
      [],
    );

    const dependencies = (prefetchAttachmentVideos as jest.Mock).mock
      .calls[0][4] as {
      whenImagesIdle: () => Promise<void>;
      isImagesIdle: () => boolean;
    };
    const imagePrefetcher =
      sharedConsoleImagePrefetcher as typeof sharedConsoleImagePrefetcher & {
        whenVideoPrefetchMayStart: jest.Mock;
        mayStartVideoPrefetch: jest.Mock;
      };
    const whenVideoPrefetchMayStart = imagePrefetcher.whenVideoPrefetchMayStart;
    const mayStartVideoPrefetch = imagePrefetcher.mayStartVideoPrefetch;
    const expectedWhenResult = Promise.resolve();
    whenVideoPrefetchMayStart.mockReturnValueOnce(expectedWhenResult);
    mayStartVideoPrefetch.mockReturnValueOnce(true);

    expect(dependencies.whenImagesIdle()).toBe(expectedWhenResult);
    expect(dependencies.isImagesIdle()).toBe(true);
    expect(whenVideoPrefetchMayStart).toHaveBeenCalledWith(itemUrl);
    expect(mayStartVideoPrefetch).toHaveBeenCalledWith(itemUrl);
  });
});
