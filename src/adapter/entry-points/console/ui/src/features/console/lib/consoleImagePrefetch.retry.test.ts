import { createImagePrefetcher } from './consoleImagePrefetch';

describe('createImagePrefetcher retry behavior', () => {
  const imageProtectionCases = [
    {
      name: 'refetches an image when its item leaves and returns to the board',
      expectedFetchCount: 2,
      itemLeavesBoard: true,
    },
    {
      name: 'does not refetch an image while its item stays on the board',
      expectedFetchCount: 1,
      itemLeavesBoard: false,
    },
  ];

  it.each(imageProtectionCases)(
    '$name',
    async ({ expectedFetchCount, itemLeavesBoard }) => {
      const imageSource = 'https://github.com/user-attachments/assets/board';
      const proxyUrl = `proxy:${imageSource}`;
      const fetchImage = jest.fn(async () => undefined);
      const prefetcher = createImagePrefetcher({
        concurrency: 1,
        buildProxyUrl: () => proxyUrl,
        fetchImage,
      });

      prefetcher.protectItems(['item-a']);
      prefetcher.enqueue('item-a', [`![board](${imageSource})`]);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      prefetcher.protectItems(itemLeavesBoard ? [] : ['item-a']);
      prefetcher.enqueue('item-a', [`![board](${imageSource})`]);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      expect(fetchImage).toHaveBeenCalledTimes(expectedFetchCount);
    },
  );

  it('retries a failed image fetch and stores the successful result', async () => {
    const imageSource = 'https://github.com/user-attachments/assets/retry';
    const proxyUrl = `proxy:${imageSource}`;
    const cache = new Map<string, string>();
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImage = jest.fn(async (requestedProxyUrl: string) => {
      if (fetchImage.mock.calls.length === 1) {
        throw new Error('offline');
      }
      cache.set(requestedProxyUrl, 'stored');
    });
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: () => proxyUrl,
      fetchImage,
    });

    prefetcher.enqueue('item', [`![retry](${imageSource})`]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(fetchImage).toHaveBeenCalledTimes(1);

    prefetcher.enqueue('item', [`![retry](${imageSource})`]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(cache.get(proxyUrl)).toBe('stored');
    warning.mockRestore();
  });

  it('fetches the same image once for each repository and dedupes the same item', async () => {
    const imageSource = 'https://github.com/user-attachments/assets/shared';
    const fetchImage = jest.fn(async (requestedProxyUrl: string) => {
      expect(requestedProxyUrl).toContain(imageSource);
    });
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (source, itemUrl) => `${source}?repository=${itemUrl}`,
      fetchImage,
    });

    prefetcher.enqueue('https://github.com/owner/repository-x/issues/1', [
      `![shared](${imageSource})`,
    ]);
    prefetcher.enqueue('https://github.com/owner/repository-y/issues/1', [
      `![shared](${imageSource})`,
    ]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    prefetcher.enqueue('https://github.com/owner/repository-y/issues/1', [
      `![shared](${imageSource})`,
    ]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(fetchImage.mock.calls.map(([proxyUrl]) => proxyUrl)).toEqual([
      `${imageSource}?repository=https://github.com/owner/repository-x/issues/1`,
      `${imageSource}?repository=https://github.com/owner/repository-y/issues/1`,
    ]);
  });
});
