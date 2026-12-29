import { createImagePrefetcher } from './consoleImagePrefetch';

const flushMicrotasks = async (): Promise<void> => {
  for (let step = 0; step < 50; step += 1) {
    await Promise.resolve();
  }
};

const image = (name: string): string =>
  `![${name}](https://github.com/user-attachments/assets/${name})`;

// Starts one blocking image so the later enqueues stay queued, then returns
// the order in which the queued images start once each release is called.
const startOrderAfterBlocking = async (
  arrange: (prefetcher: ReturnType<typeof createImagePrefetcher>) => void,
): Promise<string[]> => {
  const started: string[] = [];
  const releases: Array<() => void> = [];
  const prefetcher = createImagePrefetcher({
    concurrency: 1,
    buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}|${src}`,
    fetchImage: (proxyUrl: string) => {
      started.push(proxyUrl);
      return new Promise<void>((resolve) => {
        releases.push(resolve);
      });
    },
  });
  prefetcher.enqueue('item-first', [image('first')]);
  prefetcher.enqueue('item-plain', [image('plain')]);
  prefetcher.enqueue('item-updated', [image('updated')]);
  arrange(prefetcher);
  for (let index = 0; index < releases.length; index += 1) {
    releases[index]();
    await flushMicrotasks();
  }
  return started.map((proxyUrl) => proxyUrl.split('|')[0]);
};

describe('createImagePrefetcher preferred items', () => {
  it('fetches images of preferred items before images of other items', async () => {
    const order = await startOrderAfterBlocking((prefetcher) => {
      prefetcher.setPreferredItemUrls(['item-updated']);
    });

    expect(order).toEqual(['item-first', 'item-updated', 'item-plain']);
  });

  it('keeps the selected item ahead of preferred items', async () => {
    const order = await startOrderAfterBlocking((prefetcher) => {
      prefetcher.setPreferredItemUrls(['item-updated']);
      prefetcher.prioritize('item-plain');
    });

    expect(order).toEqual(['item-first', 'item-plain', 'item-updated']);
  });
});
