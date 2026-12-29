import { createImagePrefetcher } from './consoleImagePrefetch';

const flushMicrotasks = async (): Promise<void> => {
  for (let step = 0; step < 50; step += 1) {
    await Promise.resolve();
  }
};

describe('createImagePrefetcher whenIdle', () => {
  it('resolves only after every queued and in-flight image has finished', async () => {
    const releases: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    });
    prefetcher.enqueue('item-a', [
      '![one](https://github.com/user-attachments/assets/one)',
      '![two](https://github.com/user-attachments/assets/two)',
    ]);
    let idle = false;
    const idlePromise = prefetcher.whenIdle().then(() => {
      idle = true;
    });

    await flushMicrotasks();
    expect(idle).toBe(false);

    releases[0]();
    await flushMicrotasks();
    expect(releases).toHaveLength(2);
    expect(idle).toBe(false);

    releases[1]();
    await idlePromise;
    expect(idle).toBe(true);
  });

  it('resolves at once when nothing is pending', async () => {
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: async () => undefined,
    });

    await expect(prefetcher.whenIdle()).resolves.toBeUndefined();
  });
});
