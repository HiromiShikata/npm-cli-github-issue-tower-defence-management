import { extractProxyableImageUrlsFromMarkdown } from './consoleImagePrefetch';
import type { ConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  type ItemDetailPrefetchTarget,
} from './consoleItemDetailPrefetch';

const target = (url: string): ItemDetailPrefetchTarget => ({
  url,
  isPr: false,
  loadsRelatedPullRequests: false,
  signature: url,
});

const client: ConsoleApiClient = {
  fetchItemBody: async () => '',
  fetchCrossReferences: async () => [],
  fetchComments: async () => [],
  fetchPrFiles: async () => [],
  fetchPrCommits: async () => [],
  fetchRelatedPrs: async () => [],
  fetchIssueState: async () => ({}) as never,
  fetchPullRequestStatus: async () => ({}) as never,
};

describe('console prefetch current behaviour pins', () => {
  it('keeps proxyable image extraction order, deduplication, and code exclusion', () => {
    const markdown = [
      '![one](https://github.com/user-attachments/assets/one)',
      '`![code](https://github.com/user-attachments/assets/code)`',
      '<img src="https://private-user-images.githubusercontent.com/1/two.png">',
      '![duplicate](https://github.com/user-attachments/assets/one)',
      '![external](https://example.com/external.png)',
    ].join('\n');

    expect(extractProxyableImageUrlsFromMarkdown(markdown)).toEqual([
      'https://github.com/user-attachments/assets/one',
      'https://private-user-images.githubusercontent.com/1/two.png',
    ]);
  });

  it('delivers stored sources as one ordered payload and retains no more than 50 images', async () => {
    const originalImage = globalThis.Image;
    const imageSources: string[] = [];
    class RecordingImage {
      set src(value: string) {
        imageSources.push(value);
      }
    }
    Object.defineProperty(globalThis, 'Image', {
      configurable: true,
      value: RecordingImage,
    });
    try {
      const sources = Array.from(
        { length: 51 },
        (_value, index) =>
          `![image-${index}](https://github.com/user-attachments/assets/${index})`,
      );
      const onMarkdownFetched = jest.fn();
      const prefetcher = createItemDetailPrefetcher({
        client,
        signatureStore: { load: () => ({}), save: () => undefined },
        hasLocalCopy: async () => true,
        concurrency: 1,
        onNetworkFailure: jest.fn(),
        readLocalMarkdownSources: async () => sources,
        onMarkdownFetched,
      });

      await prefetcher.warmStored([target('stored-item')]);
      for (let index = 0; index < 20; index += 1) await Promise.resolve();

      expect(onMarkdownFetched).toHaveBeenCalledTimes(1);
      expect(onMarkdownFetched).toHaveBeenCalledWith('stored-item', sources);
      expect(imageSources).toHaveLength(50);
      expect(imageSources[0]).toContain('%2F0');
      expect(imageSources[49]).toContain('%2F49');
    } finally {
      Object.defineProperty(globalThis, 'Image', {
        configurable: true,
        value: originalImage,
      });
    }
  });
});
