import { createImagePrefetcher } from './consoleImagePrefetch';

describe('createImagePrefetcher image protection', () => {
  const settle = (): Promise<void> =>
    new Promise<void>((resolve) => setTimeout(resolve, 0));
  const buildProxyUrl = (src: string, itemUrl: string): string =>
    `${itemUrl}:${src}`;
  const asset = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const markdownOf = (...names: string[]): string =>
    names.map((name) => `![${name}](${asset(name)})`).join('\n');

  it('passes the proxy URLs of every known image of the protected items, de-duplicated', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 2,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('item-a', [
      markdownOf('one', 'two'),
      markdownOf('two', 'three'),
    ]);
    prefetcher.enqueue('item-b', [markdownOf('four')]);
    prefetcher.enqueue('item-c', [markdownOf('five')]);
    await settle();

    prefetcher.protectItems(['item-a', 'item-b', 'item-a']);

    expect(protectImages).toHaveBeenCalledTimes(1);
    expect([...protectImages.mock.calls[0][0]].sort()).toEqual(
      [
        `item-a:${asset('one')}`,
        `item-a:${asset('two')}`,
        `item-a:${asset('three')}`,
        `item-b:${asset('four')}`,
      ].sort(),
    );
  });

  it('orders the reported proxy URLs by the order of the protected item URLs, first item first', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 2,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('item-a', [markdownOf('a-one', 'a-two')]);
    prefetcher.enqueue('item-b', [markdownOf('b-one')]);
    prefetcher.enqueue('item-c', [markdownOf('c-one', 'c-two')]);
    await settle();

    prefetcher.protectItems(['item-c', 'item-a', 'item-b']);

    expect(protectImages).toHaveBeenCalledTimes(1);
    expect(protectImages.mock.calls[0][0]).toEqual([
      `item-c:${asset('c-one')}`,
      `item-c:${asset('c-two')}`,
      `item-a:${asset('a-one')}`,
      `item-a:${asset('a-two')}`,
      `item-b:${asset('b-one')}`,
    ]);
  });

  it('moves queued images of the protected items to the front of the queue', async () => {
    const calls: string[] = [];
    const release: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl,
      fetchImage: async (proxyUrl: string) => {
        calls.push(proxyUrl);
        await new Promise<void>((resolve) => release.push(resolve));
      },
    });
    prefetcher.enqueue('item-a', [markdownOf('blocking')]);
    prefetcher.enqueue('item-c', [markdownOf('c-one')]);
    prefetcher.enqueue('item-b', [markdownOf('b-one', 'b-two')]);
    prefetcher.enqueue('item-d', [markdownOf('d-one')]);

    prefetcher.protectItems(['item-b']);
    for (let step = 0; step < 4; step += 1) {
      release.shift()?.();
      await settle();
    }

    expect(calls).toEqual([
      `item-a:${asset('blocking')}`,
      `item-b:${asset('b-one')}`,
      `item-b:${asset('b-two')}`,
      `item-c:${asset('c-one')}`,
      `item-d:${asset('d-one')}`,
    ]);
  });

  it.each([
    {
      name: 'an enqueue for a protected item',
      enqueuedItemUrl: 'item-a',
      expectedCallCount: 2,
      expectedLastUrls: [`item-a:${asset('one')}`, `item-a:${asset('late')}`],
    },
    {
      name: 'an enqueue for an item that is not protected',
      enqueuedItemUrl: 'item-z',
      expectedCallCount: 1,
      expectedLastUrls: [`item-a:${asset('one')}`],
    },
  ])(
    'reports again after $name',
    async ({ enqueuedItemUrl, expectedCallCount, expectedLastUrls }) => {
      jest.useFakeTimers();
      const protectImages = jest.fn();
      const prefetcher = createImagePrefetcher({
        concurrency: 1,
        buildProxyUrl,
        fetchImage: () => Promise.resolve(),
        protectImages,
      });
      prefetcher.enqueue('item-a', [markdownOf('one')]);
      prefetcher.protectItems(['item-a']);

      prefetcher.enqueue(enqueuedItemUrl, [markdownOf('late')]);
      await jest.advanceTimersByTimeAsync(10000);
      jest.useRealTimers();

      expect(protectImages).toHaveBeenCalledTimes(expectedCallCount);
      expect(
        [...protectImages.mock.calls[expectedCallCount - 1][0]].sort(),
      ).toEqual([...expectedLastUrls].sort());
    },
  );

  it('does not call protectImages when no item is protected', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });

    prefetcher.enqueue('item-a', [markdownOf('one')]);
    prefetcher.protectItems([]);
    prefetcher.enqueue('item-b', [markdownOf('two')]);
    await settle();

    expect(protectImages).not.toHaveBeenCalled();
  });

  it('replaces the earlier protected items', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('item-a', [markdownOf('one')]);
    prefetcher.enqueue('item-b', [markdownOf('two')]);

    prefetcher.protectItems(['item-a']);
    prefetcher.protectItems(['item-b']);
    prefetcher.enqueue('item-a', [markdownOf('late')]);
    await settle();

    expect(protectImages).toHaveBeenCalledTimes(2);
    expect(protectImages.mock.calls[1][0]).toEqual([`item-b:${asset('two')}`]);
  });

  it('protects items without throwing when no protectImages option is given', () => {
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
    });
    prefetcher.enqueue('item-a', [markdownOf('one')]);

    expect(() => prefetcher.protectItems(['item-a'])).not.toThrow();
  });
});

describe('createImagePrefetcher board image groups', () => {
  const settle = (): Promise<void> =>
    new Promise<void>((resolve) => setTimeout(resolve, 0));
  const buildProxyUrl = (src: string, itemUrl: string): string =>
    `${itemUrl}:${src}`;
  const asset = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const markdownOf = (...names: string[]): string =>
    names.map((name) => `![${name}](${asset(name)})`).join('\n');

  it('reports each board with the proxy URLs of its items and nothing released on the first report', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 2,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('item-a', [markdownOf('one')]);
    prefetcher.enqueue('item-b', [markdownOf('two')]);
    await settle();

    prefetcher.protectItems(
      ['item-a', 'item-b'],
      [
        { boardKey: 'project-x', itemUrls: ['item-a'] },
        { boardKey: 'project-y', itemUrls: ['item-b'] },
      ],
    );

    expect(protectImages).toHaveBeenCalledTimes(1);
    expect(protectImages.mock.calls[0][1]).toEqual([
      {
        boardKey: 'project-x',
        imageProxyUrls: [`item-a:${asset('one')}`],
        releasedImageProxyUrls: [],
      },
      {
        boardKey: 'project-y',
        imageProxyUrls: [`item-b:${asset('two')}`],
        releasedImageProxyUrls: [],
      },
    ]);
  });

  it('releases the proxy URLs of an item that the next report no longer lists in its board', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 2,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('item-a', [markdownOf('one')]);
    prefetcher.enqueue('item-b', [markdownOf('two')]);
    await settle();
    prefetcher.protectItems(
      ['item-a', 'item-b'],
      [{ boardKey: 'project-x', itemUrls: ['item-a', 'item-b'] }],
    );

    prefetcher.protectItems(
      ['item-a'],
      [{ boardKey: 'project-x', itemUrls: ['item-a'] }],
    );

    expect(protectImages.mock.calls[1][1]).toEqual([
      {
        boardKey: 'project-x',
        imageProxyUrls: [`item-a:${asset('one')}`],
        releasedImageProxyUrls: [`item-b:${asset('two')}`],
      },
    ]);
  });
});

describe('createImagePrefetcher background board groups', () => {
  const settle = (): Promise<void> =>
    new Promise<void>((resolve) => setTimeout(resolve, 0));
  const buildProxyUrl = (src: string, itemUrl: string): string =>
    `${itemUrl}:${src}`;
  const asset = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const markdownOf = (...names: string[]): string =>
    names.map((name) => `![${name}](${asset(name)})`).join('\n');

  it('reports a background project board, adds its images, and releases an item that leaves it', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 2,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('item-a', [markdownOf('one')]);
    prefetcher.enqueue('background-1', [markdownOf('bg-one')]);
    prefetcher.enqueue('background-2', [markdownOf('bg-two')]);
    await settle();
    prefetcher.protectItems(
      ['item-a'],
      [{ boardKey: 'project-x', itemUrls: ['item-a'] }],
    );

    prefetcher.setBackgroundBoardItemUrls('project-y', [
      'background-1',
      'background-2',
    ]);
    prefetcher.setBackgroundBoardItemUrls('project-y', ['background-1']);

    const lastPayload = protectImages.mock.calls.at(-1)?.[1];
    expect(lastPayload).toEqual(
      expect.arrayContaining([
        {
          boardKey: 'project-y',
          imageProxyUrls: [`background-1:${asset('bg-one')}`],
          releasedImageProxyUrls: [`background-2:${asset('bg-two')}`],
        },
      ]),
    );
  });
});

describe('createImagePrefetcher background and open board of the same project', () => {
  const settle = (): Promise<void> =>
    new Promise<void>((resolve) => setTimeout(resolve, 0));
  const buildProxyUrl = (src: string, itemUrl: string): string =>
    `${itemUrl}:${src}`;
  const asset = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const markdownOf = (...names: string[]): string =>
    names.map((name) => `![${name}](${asset(name)})`).join('\n');

  it('pins the images of a background refresh of an already visited project, together with its open board', async () => {
    const protectImages = jest.fn();
    const prefetcher = createImagePrefetcher({
      concurrency: 2,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('item-a', [markdownOf('one')]);
    prefetcher.enqueue('item-new', [markdownOf('new')]);
    await settle();
    prefetcher.protectItems(
      ['item-a'],
      [{ boardKey: 'project-x', itemUrls: ['item-a'] }],
    );

    prefetcher.setBackgroundBoardItemUrls('project-x', ['item-new']);

    expect(protectImages.mock.calls.at(-1)?.[1]).toEqual([
      {
        boardKey: 'project-x',
        imageProxyUrls: expect.arrayContaining([
          `item-a:${asset('one')}`,
          `item-new:${asset('new')}`,
        ]),
        releasedImageProxyUrls: [],
      },
    ]);
  });
});

describe('createImagePrefetcher starts fetches only after the protection notice is confirmed', () => {
  const settle = (): Promise<void> =>
    new Promise<void>((resolve) => setTimeout(resolve, 0));
  const buildProxyUrl = (src: string, itemUrl: string): string =>
    `${itemUrl}:${src}`;
  const asset = (name: string): string =>
    `https://github.com/user-attachments/assets/${name}`;
  const markdownOf = (...names: string[]): string =>
    names.map((name) => `![${name}](${asset(name)})`).join('\n');

  it('does not fetch an image while the protection notice sent before it is unconfirmed', async () => {
    let confirmProtection: () => void = () => undefined;
    const fetchImage = jest.fn(() => Promise.resolve());
    const prefetcher = createImagePrefetcher({
      concurrency: 2,
      buildProxyUrl,
      fetchImage,
      protectImages: () =>
        new Promise<void>((resolve) => {
          confirmProtection = resolve;
        }),
    });
    prefetcher.protectItems(['item-a']);
    prefetcher.enqueue('item-a', [markdownOf('one', 'two')]);
    await settle();

    expect(fetchImage).not.toHaveBeenCalled();

    confirmProtection();
    await settle();

    expect(fetchImage).toHaveBeenCalledTimes(2);
  });
});
