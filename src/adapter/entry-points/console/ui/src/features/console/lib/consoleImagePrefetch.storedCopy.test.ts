import { createImagePrefetcher } from './consoleImagePrefetch';

type ImagePrefetcherOptions = Parameters<typeof createImagePrefetcher>[0];

describe('createImagePrefetcher with stored copies', () => {
  const settle = (): Promise<void> =>
    new Promise<void>((resolve) => setTimeout(resolve, 0));
  const buildProxyUrl = (src: string, itemUrl: string): string =>
    `${itemUrl}:${src}`;
  const asset = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;

  it('does not fetch an image that already has a stored copy, keeps it in the protection payload, and records no failure', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const protectImages = jest.fn();
    const fetchImage = jest.fn(() =>
      Promise.reject(new Error('must not fetch')),
    );
    const hasStoredCopy = jest.fn(() => Promise.resolve(true));
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl,
      fetchImage,
      protectImages,
      hasStoredCopy,
    } as ImagePrefetcherOptions);

    prefetcher.enqueue('item-a', [`![one](${asset('one')})`]);
    await settle();
    prefetcher.protectItems(['item-a']);

    expect(fetchImage).toHaveBeenCalledTimes(0);
    expect(warning).not.toHaveBeenCalled();
    expect(protectImages).toHaveBeenCalledTimes(1);
    expect(protectImages.mock.calls[0][0]).toEqual([`item-a:${asset('one')}`]);
    warning.mockRestore();
  });

  it('asks hasStoredCopy with the same proxy URL that the fetch would use', async () => {
    const fetchImage = jest.fn(() => Promise.resolve());
    const hasStoredCopy = jest.fn(() => Promise.resolve(false));
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl,
      fetchImage,
      hasStoredCopy,
    } as ImagePrefetcherOptions);

    prefetcher.enqueue('item-b', [`![two](${asset('two')})`]);
    await settle();

    expect(hasStoredCopy).toHaveBeenCalledWith(`item-b:${asset('two')}`);
  });

  it('reports an item as failed after its image failed and clears it once the retry succeeds', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    let failing = true;
    const fetchImage = jest.fn(() =>
      failing ? Promise.reject(new Error('offline')) : Promise.resolve(),
    );
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl,
      fetchImage,
    } as ImagePrefetcherOptions);

    prefetcher.enqueue('item-c', [`![three](${asset('three')})`]);
    await settle();
    expect(prefetcher.hasFailedItem('item-c')).toBe(true);
    expect(prefetcher.hasFailedItem('item-other')).toBe(false);

    failing = false;
    prefetcher.retryFailed();
    await settle();

    expect(prefetcher.hasFailedItem('item-c')).toBe(false);
    warning.mockRestore();
  });
});
