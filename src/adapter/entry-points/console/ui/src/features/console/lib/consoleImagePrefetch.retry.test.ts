import { createImagePrefetcher } from './consoleImagePrefetch';

describe('createImagePrefetcher retry behavior', () => {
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
});
