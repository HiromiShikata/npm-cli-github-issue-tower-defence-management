import { createImagePrefetcher } from './consoleImagePrefetch';

describe('createImagePrefetcher protected-image additions', () => {
  const asset = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const markdownOf = (...names: string[]): string =>
    names.map((name) => `![${name}](${asset(name)})`).join('\n');
  const buildProxyUrl = jest.fn(
    (src: string, itemUrl: string): string => `${itemUrl}:${src}`,
  );

  afterEach(() => {
    jest.useRealTimers();
    buildProxyUrl.mockClear();
  });

  it('reports only each newly added protected pair and never rebuilds the full set', () => {
    jest.useFakeTimers();
    const protectImages = jest.fn();
    const protectAddedImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 0,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
      protectAddedImages,
    } as Parameters<typeof createImagePrefetcher>[0] & {
      protectAddedImages: (addedProxyUrls: string[]) => void;
    });
    const itemUrls = Array.from({ length: 120 }, (_, index) => `item-${index}`);
    itemUrls.forEach((itemUrl, index) => {
      prefetcher.enqueue(itemUrl, [markdownOf(`initial-${index}`)]);
    });
    prefetcher.protectItems(itemUrls);
    protectImages.mockClear();
    protectAddedImages.mockClear();
    buildProxyUrl.mockClear();

    itemUrls.forEach((itemUrl, index) => {
      prefetcher.enqueue(itemUrl, [markdownOf(`added-${index}`)]);
      jest.advanceTimersByTime(500);
    });

    expect(protectImages).not.toHaveBeenCalled();
    expect(protectAddedImages).toHaveBeenCalledTimes(itemUrls.length);
    expect(protectAddedImages.mock.calls.flatMap(([urls]) => urls)).toEqual(
      itemUrls.map((itemUrl, index) => `${itemUrl}:${asset(`added-${index}`)}`),
    );
    expect(buildProxyUrl).toHaveBeenCalledTimes(itemUrls.length);
    expect(
      new Set(
        buildProxyUrl.mock.calls.map(([src, itemUrl]) => `${src}:${itemUrl}`),
      ).size,
    ).toBe(itemUrls.length);

    prefetcher.protectItems(itemUrls);
    expect(protectImages).not.toHaveBeenCalled();
    expect(protectAddedImages).toHaveBeenCalledTimes(itemUrls.length);
  });

  it('passes only additions grouped by board with empty release lists', () => {
    const protectImages = jest.fn();
    const protectAddedImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 0,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}:${src}`,
      fetchImage: () => Promise.resolve(),
      protectImages,
      protectAddedImages,
    } as Parameters<typeof createImagePrefetcher>[0] & {
      protectAddedImages: (
        addedProxyUrls: string[],
        groups?: unknown[],
      ) => void;
    });
    prefetcher.enqueue('item-a', [markdownOf('initial-a')]);
    prefetcher.enqueue('item-b', [markdownOf('initial-b')]);
    prefetcher.protectItems(
      ['item-a', 'item-b'],
      [
        { boardKey: 'board-a', itemUrls: ['item-a'] },
        { boardKey: 'board-b', itemUrls: ['item-b'] },
      ],
    );
    protectImages.mockClear();
    protectAddedImages.mockClear();

    prefetcher.enqueue('item-a', [markdownOf('added-a')]);
    prefetcher.enqueue('item-b', [markdownOf('added-b')]);

    expect(protectImages).not.toHaveBeenCalled();
    expect(protectAddedImages).toHaveBeenCalledTimes(2);
    expect(protectAddedImages.mock.calls).toEqual([
      [
        [`item-a:${asset('added-a')}`],
        [
          {
            boardKey: 'board-a',
            imageProxyUrls: [`item-a:${asset('added-a')}`],
            releasedImageProxyUrls: [],
          },
        ],
      ],
      [
        [`item-b:${asset('added-b')}`],
        [
          {
            boardKey: 'board-b',
            imageProxyUrls: [`item-b:${asset('added-b')}`],
            releasedImageProxyUrls: [],
          },
        ],
      ],
    ]);
  });

  it('ignores known pairs and unprotected items', () => {
    const protectAddedImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 0,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}:${src}`,
      fetchImage: () => Promise.resolve(),
      protectAddedImages,
    } as Parameters<typeof createImagePrefetcher>[0] & {
      protectAddedImages: (addedProxyUrls: string[]) => void;
    });
    prefetcher.enqueue('item-a', [markdownOf('same')]);
    prefetcher.protectItems(['item-a']);
    prefetcher.enqueue('item-a', [markdownOf('same')]);
    prefetcher.enqueue('item-b', [markdownOf('unprotected')]);

    expect(protectAddedImages).not.toHaveBeenCalled();
  });
});
