import { createImagePrefetcher } from './consoleImagePrefetch';

describe('createImagePrefetcher current behaviour', () => {
  const settle = (): Promise<void> =>
    new Promise<void>((resolve) => setTimeout(resolve, 0));
  const buildProxyUrl = (src: string, itemUrl: string): string =>
    `${itemUrl}:${src}`;
  const asset = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;

  it('includes the images of a protected item in the protectImages payload', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('item-a', [`![one](${asset('one')})`]);
    await settle();

    prefetcher.protectItems(['item-a']);

    expect(protectImages).toHaveBeenCalledTimes(1);
    expect(protectImages.mock.calls[0][0]).toEqual([`item-a:${asset('one')}`]);
  });

  it('keeps retrying a failing image fetch beyond maxAttempts', async () => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImage = jest.fn(() => Promise.reject(new Error('offline')));
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      maxAttempts: 2,
      buildProxyUrl,
      fetchImage,
    });

    prefetcher.enqueue('item-a', [`![broken](${asset('broken')})`]);
    await jest.advanceTimersByTimeAsync(16_000);

    expect(fetchImage.mock.calls.length).toBeGreaterThan(2);
    expect(warning).toHaveBeenCalled();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
});
