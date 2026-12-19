import { createImagePrefetcher } from './consoleImagePrefetch';

type ImagePrefetcherOptions = Parameters<typeof createImagePrefetcher>[0];

type ProtectionCall = [
  string[],
  (
    | Array<{
        boardKey: string;
        imageProxyUrls: string[];
        releasedImageProxyUrls: string[];
      }>
    | undefined
  ),
];

describe('console image protection burst reporting', () => {
  const asset = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const markdownOf = (name: string): string => `![${name}](${asset(name)})`;
  const createOptions = (
    protectImages: jest.Mock,
    buildProxyUrl: jest.Mock = jest.fn(
      (src: string, itemUrl: string) => `${itemUrl}:${src}`,
    ),
  ): ImagePrefetcherOptions => ({
    concurrency: 0,
    buildProxyUrl,
    fetchImage: () => Promise.resolve(),
    protectImages,
  });
  const advanceBurstTimers = async (): Promise<void> => {
    await jest.advanceTimersByTimeAsync(10000);
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps the last protection report complete after a burst of protected enqueues', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher(createOptions(protectImages));
    const itemUrls = Array.from({ length: 60 }, (_, index) => `item-${index}`);

    prefetcher.protectItems(itemUrls);
    itemUrls.forEach((itemUrl, index) => {
      prefetcher.enqueue(itemUrl, [markdownOf(`asset-${index}`)]);
    });
    await advanceBurstTimers();

    const lastUrls = protectImages.mock.calls.at(-1)?.[0] as string[];
    expect(lastUrls).toEqual(
      itemUrls.map((itemUrl, index) => `${itemUrl}:${asset(`asset-${index}`)}`),
    );
  });

  it('keeps every board image protected without releasing a URL in the final report', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher(createOptions(protectImages));
    const itemUrls = Array.from({ length: 60 }, (_, index) => `item-${index}`);
    const boardGroups = [
      { boardKey: 'board-a', itemUrls: itemUrls.slice(0, 30) },
      { boardKey: 'board-b', itemUrls: itemUrls.slice(30) },
    ];

    itemUrls.forEach((itemUrl, index) => {
      prefetcher.enqueue(itemUrl, [markdownOf(`asset-${index}`)]);
    });
    prefetcher.protectItems(itemUrls, boardGroups);
    await advanceBurstTimers();

    const calls = protectImages.mock.calls as ProtectionCall[];
    expect(
      calls
        .flatMap(([, groups]) => groups ?? [])
        .flatMap((group) => group.releasedImageProxyUrls),
    ).toEqual([]);
    expect(calls.at(-1)?.[1]).toEqual([
      {
        boardKey: 'board-a',
        imageProxyUrls: itemUrls
          .slice(0, 30)
          .map((itemUrl, index) => `${itemUrl}:${asset(`asset-${index}`)}`),
        releasedImageProxyUrls: [],
      },
      {
        boardKey: 'board-b',
        imageProxyUrls: itemUrls
          .slice(30)
          .map(
            (itemUrl, index) => `${itemUrl}:${asset(`asset-${index + 30}`)}`,
          ),
        releasedImageProxyUrls: [],
      },
    ]);
  });

  it('coalesces a protected enqueue burst into at most two protection reports', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher(createOptions(protectImages));
    const itemUrls = Array.from({ length: 60 }, (_, index) => `item-${index}`);

    prefetcher.protectItems(itemUrls);
    itemUrls.forEach((itemUrl, index) => {
      prefetcher.enqueue(itemUrl, [markdownOf(`asset-${index}`)]);
    });
    await advanceBurstTimers();

    expect(protectImages).toHaveBeenCalledTimes(2);
  });

  it('bounds proxy URL rebuilding during a protected enqueue burst', async () => {
    const protectImages = jest.fn();
    const buildProxyUrl = jest.fn(
      (src: string, itemUrl: string) => `${itemUrl}:${src}`,
    );
    const prefetcher = createImagePrefetcher(
      createOptions(protectImages, buildProxyUrl),
    );
    const itemUrls = Array.from({ length: 60 }, (_, index) => `item-${index}`);

    prefetcher.protectItems(itemUrls);
    itemUrls.forEach((itemUrl, index) => {
      prefetcher.enqueue(itemUrl, [markdownOf(`asset-${index}`)]);
    });
    await advanceBurstTimers();

    expect(buildProxyUrl.mock.calls.length).toBeLessThanOrEqual(60 * 3);
  });

  it('does not repost an unchanged protected image set', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher(createOptions(protectImages));
    const itemUrl = 'item-known';

    prefetcher.enqueue(itemUrl, [markdownOf('known')]);
    prefetcher.protectItems([itemUrl]);
    protectImages.mockClear();
    prefetcher.protectItems([itemUrl]);
    prefetcher.enqueue(itemUrl, [markdownOf('known')]);
    await advanceBurstTimers();

    expect(protectImages).not.toHaveBeenCalled();
  });

  it('keeps the final spaced-burst report complete without releasing group URLs', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher(createOptions(protectImages));
    const itemCount = 120;
    const itemIntervalMs = 500;
    const itemUrls = Array.from(
      { length: itemCount },
      (_, index) => `item-${index}`,
    );
    const boardGroups = [{ boardKey: 'board-a', itemUrls }];

    prefetcher.protectItems(itemUrls, boardGroups);
    for (const [index, itemUrl] of itemUrls.entries()) {
      prefetcher.enqueue(itemUrl, [markdownOf(`asset-${index}`)]);
      await jest.advanceTimersByTimeAsync(itemIntervalMs);
    }
    await jest.advanceTimersByTimeAsync(10000);

    const calls = protectImages.mock.calls as ProtectionCall[];
    expect(calls.at(-1)?.[0]).toEqual(
      itemUrls.map((itemUrl, index) => `${itemUrl}:${asset(`asset-${index}`)}`),
    );
    expect(
      calls
        .flatMap(([, groups]) => groups ?? [])
        .flatMap((group) => group.releasedImageProxyUrls),
    ).toEqual([]);
  });

  it('reuses each protected item image proxy URL across a spaced burst', async () => {
    const protectImages = jest.fn();
    const buildProxyUrl = jest.fn(
      (src: string, itemUrl: string) => `${itemUrl}:${src}`,
    );
    const prefetcher = createImagePrefetcher(
      createOptions(protectImages, buildProxyUrl),
    );
    const itemCount = 120;
    const itemIntervalMs = 500;
    const itemUrls = Array.from(
      { length: itemCount },
      (_, index) => `item-${index}`,
    );

    prefetcher.protectItems(itemUrls);
    protectImages.mockClear();
    for (const [index, itemUrl] of itemUrls.entries()) {
      prefetcher.enqueue(itemUrl, [markdownOf(`asset-${index}`)]);
      await jest.advanceTimersByTimeAsync(itemIntervalMs);
    }
    await jest.advanceTimersByTimeAsync(10000);

    const callsByItemAndImage = new Map<string, number>();
    for (const [src, itemUrl] of buildProxyUrl.mock.calls as [
      string,
      string,
    ][]) {
      const key = `${itemUrl}\n${src}`;
      callsByItemAndImage.set(key, (callsByItemAndImage.get(key) ?? 0) + 1);
    }
    expect(callsByItemAndImage.size).toBe(itemCount);
    expect(Math.max(...callsByItemAndImage.values())).toBeLessThanOrEqual(2);
    expect(protectImages.mock.calls.at(-1)?.[0]).toEqual(
      itemUrls.map((itemUrl, index) => `${itemUrl}:${asset(`asset-${index}`)}`),
    );
  });

  it('posts the complete spaced-burst set within five seconds of the last enqueue', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher(createOptions(protectImages));
    const itemCount = 120;
    const itemIntervalMs = 500;
    const finalReportDeadlineMs = 5000;
    const itemUrls = Array.from(
      { length: itemCount },
      (_, index) => `item-${index}`,
    );

    prefetcher.protectItems(itemUrls);
    for (const [index, itemUrl] of itemUrls.slice(0, -1).entries()) {
      prefetcher.enqueue(itemUrl, [markdownOf(`asset-${index}`)]);
      await jest.advanceTimersByTimeAsync(itemIntervalMs);
    }
    const lastIndex = itemUrls.length - 1;
    protectImages.mockClear();
    prefetcher.enqueue(itemUrls[lastIndex], [markdownOf(`asset-${lastIndex}`)]);
    await jest.advanceTimersByTimeAsync(itemIntervalMs);
    await jest.advanceTimersByTimeAsync(finalReportDeadlineMs - itemIntervalMs);

    expect(protectImages).toHaveBeenCalled();
    expect(protectImages.mock.calls.at(-1)?.[0]).toEqual(
      itemUrls.map((itemUrl, index) => `${itemUrl}:${asset(`asset-${index}`)}`),
    );
  });
});
