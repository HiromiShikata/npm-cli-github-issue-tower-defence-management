import {
  createImagePrefetcher,
  extractProxyableImageUrlsFromMarkdown,
} from './consoleImagePrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

describe('extractProxyableImageUrlsFromMarkdown', () => {
  it.each([
    [
      'markdown image',
      '![one](https://github.com/user-attachments/assets/one)',
      ['https://github.com/user-attachments/assets/one'],
    ],
    [
      'html image',
      '<img src="https://private-user-images.githubusercontent.com/1/two.png">',
      ['https://private-user-images.githubusercontent.com/1/two.png'],
    ],
    [
      'duplicates and non proxyable images',
      '![one](https://github.com/user-attachments/assets/one) ![same](https://github.com/user-attachments/assets/one) ![x](https://example.com/x.png) ![d](data:image/png;base64,x)',
      ['https://github.com/user-attachments/assets/one'],
    ],
  ])('%s', (_name, markdown, expected) => {
    expect(extractProxyableImageUrlsFromMarkdown(markdown)).toEqual(expected);
  });

  it('returns no URLs for empty text', () => {
    expect(extractProxyableImageUrlsFromMarkdown('  ')).toEqual([]);
  });
});

describe('createImagePrefetcher', () => {
  it('deduplicates sources, preserves enqueue order, and limits concurrency', async () => {
    const calls: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const release: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      gate: createConsoleRequestPriorityGate({ backgroundLimit: 2 }),
      concurrency: 2,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: async (proxyUrl: string, _signal: AbortSignal) => {
        calls.push(proxyUrl);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => release.push(resolve));
        inFlight -= 1;
      },
    });
    prefetcher.enqueue('item-a', [
      '![one](https://github.com/user-attachments/assets/one)',
      '![two](https://github.com/user-attachments/assets/two)',
    ]);
    prefetcher.enqueue('item-b', [
      '![one](https://github.com/user-attachments/assets/one)',
      '![three](https://github.com/user-attachments/assets/three)',
    ]);
    await Promise.resolve();
    expect(prefetcher.pendingCount()).toBe(3);
    expect(calls).toEqual([
      'item-a:https://github.com/user-attachments/assets/one',
      'item-a:https://github.com/user-attachments/assets/two',
    ]);
    for (const resolve of release.splice(0)) {
      resolve();
    }
    await Promise.resolve();
    expect(maxInFlight).toBeLessThanOrEqual(2);
  });

  it('warns and continues after a rejected image fetch', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImage = jest
      .fn<Promise<void>, [string, AbortSignal]>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(undefined);
    const prefetcher = createImagePrefetcher({
      gate: createConsoleRequestPriorityGate({ backgroundLimit: 2 }),
      concurrency: 1,
      buildProxyUrl: (src: string) => src,
      fetchImage,
    });
    prefetcher.enqueue('item', [
      '![one](https://github.com/user-attachments/assets/one)',
      '![two](https://github.com/user-attachments/assets/two)',
    ]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(warning).toHaveBeenCalled();
    warning.mockRestore();
  });

  it('prioritizes queued images for the selected item', async () => {
    const calls: string[] = [];
    const release: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      gate: createConsoleRequestPriorityGate({ backgroundLimit: 2 }),
      concurrency: 1,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: async (proxyUrl: string, _signal: AbortSignal) => {
        calls.push(proxyUrl);
        await new Promise<void>((resolve) => release.push(resolve));
      },
    });
    prefetcher.enqueue('item-a', [
      '![one](https://github.com/user-attachments/assets/one)',
      '![two](https://github.com/user-attachments/assets/two)',
    ]);
    prefetcher.enqueue('item-b', [
      '![three](https://github.com/user-attachments/assets/three)',
      '![four](https://github.com/user-attachments/assets/four)',
    ]);

    const prioritize = Reflect.get(prefetcher, 'prioritize');
    if (typeof prioritize !== 'function') {
      throw new Error('image prefetcher does not expose prioritize');
    }
    prioritize('item-b');
    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(calls).toEqual([
      'item-a:https://github.com/user-attachments/assets/one',
      'item-b:https://github.com/user-attachments/assets/three',
      'item-b:https://github.com/user-attachments/assets/four',
      'item-a:https://github.com/user-attachments/assets/two',
    ]);
  });

  it('prioritizes a queued image shared by the selected item and keeps its first proxy URL', async () => {
    const calls: string[] = [];
    const release: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      gate: createConsoleRequestPriorityGate({ backgroundLimit: 2 }),
      concurrency: 1,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: async (proxyUrl: string, _signal: AbortSignal) => {
        calls.push(proxyUrl);
        await new Promise<void>((resolve) => release.push(resolve));
      },
    });
    prefetcher.enqueue('item-a', [
      '![blocking](https://github.com/user-attachments/assets/blocking)',
    ]);
    prefetcher.enqueue('item-a', [
      '![shared](https://github.com/user-attachments/assets/shared)',
      '![tail](https://github.com/user-attachments/assets/tail)',
    ]);
    prefetcher.enqueue('item-b', [
      '![shared](https://github.com/user-attachments/assets/shared)',
      '![selected](https://github.com/user-attachments/assets/selected)',
    ]);
    prefetcher.prioritize('item-b');

    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();

    expect(calls).toEqual([
      'item-a:https://github.com/user-attachments/assets/blocking',
      'item-a:https://github.com/user-attachments/assets/shared',
      'item-b:https://github.com/user-attachments/assets/selected',
      'item-a:https://github.com/user-attachments/assets/tail',
    ]);
  });

  it('prioritizes entries enqueued after selecting an item', async () => {
    const calls: string[] = [];
    const release: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      gate: createConsoleRequestPriorityGate({ backgroundLimit: 2 }),
      concurrency: 1,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: async (proxyUrl: string, _signal: AbortSignal) => {
        calls.push(proxyUrl);
        await new Promise<void>((resolve) => release.push(resolve));
      },
    });
    prefetcher.enqueue('item-a', [
      '![blocking](https://github.com/user-attachments/assets/select-blocking)',
    ]);
    prefetcher.enqueue('item-c', [
      '![queued](https://github.com/user-attachments/assets/select-queued)',
    ]);
    prefetcher.prioritize('item-b');
    prefetcher.enqueue('item-b', [
      '![new](https://github.com/user-attachments/assets/select-new)',
    ]);

    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();

    expect(calls).toEqual([
      'item-a:https://github.com/user-attachments/assets/select-blocking',
      'item-b:https://github.com/user-attachments/assets/select-new',
      'item-c:https://github.com/user-attachments/assets/select-queued',
    ]);
  });

  it('replaces the current priority item', async () => {
    const calls: string[] = [];
    const release: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      gate: createConsoleRequestPriorityGate({ backgroundLimit: 2 }),
      concurrency: 1,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: async (proxyUrl: string, _signal: AbortSignal) => {
        calls.push(proxyUrl);
        await new Promise<void>((resolve) => release.push(resolve));
      },
    });
    prefetcher.enqueue('item-a', [
      '![blocking](https://github.com/user-attachments/assets/replace-blocking)',
    ]);
    prefetcher.prioritize('item-b');
    prefetcher.prioritize('item-c');
    prefetcher.enqueue('item-b', [
      '![old](https://github.com/user-attachments/assets/replace-old)',
    ]);
    prefetcher.enqueue('item-c', [
      '![current](https://github.com/user-attachments/assets/replace-current)',
    ]);

    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();

    expect(calls).toEqual([
      'item-a:https://github.com/user-attachments/assets/replace-blocking',
      'item-c:https://github.com/user-attachments/assets/replace-current',
      'item-b:https://github.com/user-attachments/assets/replace-old',
    ]);
  });

  it('prioritizes an item selected before anything is queued', async () => {
    const calls: string[] = [];
    const release: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      gate: createConsoleRequestPriorityGate({ backgroundLimit: 2 }),
      concurrency: 1,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: async (proxyUrl: string, _signal: AbortSignal) => {
        calls.push(proxyUrl);
        await new Promise<void>((resolve) => release.push(resolve));
      },
    });
    prefetcher.enqueue('item-a', [
      '![blocking](https://github.com/user-attachments/assets/empty-blocking)',
    ]);
    prefetcher.prioritize('item-b');
    prefetcher.enqueue('item-c', [
      '![queued](https://github.com/user-attachments/assets/empty-queued)',
    ]);
    prefetcher.enqueue('item-b', [
      '![selected](https://github.com/user-attachments/assets/empty-selected)',
    ]);

    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();

    expect(calls).toEqual([
      'item-a:https://github.com/user-attachments/assets/empty-blocking',
      'item-b:https://github.com/user-attachments/assets/empty-selected',
      'item-c:https://github.com/user-attachments/assets/empty-queued',
    ]);
  });

  it('appends entries for other items after the priority item entries', async () => {
    const calls: string[] = [];
    const release: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      gate: createConsoleRequestPriorityGate({ backgroundLimit: 2 }),
      concurrency: 1,
      buildProxyUrl: (src: string, itemUrl: string) => `${itemUrl}:${src}`,
      fetchImage: async (proxyUrl: string, _signal: AbortSignal) => {
        calls.push(proxyUrl);
        await new Promise<void>((resolve) => release.push(resolve));
      },
    });
    prefetcher.enqueue('item-a', [
      '![blocking](https://github.com/user-attachments/assets/back-blocking)',
    ]);
    prefetcher.enqueue('item-c', [
      '![queued](https://github.com/user-attachments/assets/back-queued)',
    ]);
    prefetcher.prioritize('item-b');
    prefetcher.enqueue('item-b', [
      '![priority](https://github.com/user-attachments/assets/back-priority)',
    ]);
    prefetcher.enqueue('item-d', [
      '![other](https://github.com/user-attachments/assets/back-other)',
    ]);

    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release.shift()?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(calls).toEqual([
      'item-a:https://github.com/user-attachments/assets/back-blocking',
      'item-b:https://github.com/user-attachments/assets/back-priority',
      'item-c:https://github.com/user-attachments/assets/back-queued',
      'item-d:https://github.com/user-attachments/assets/back-other',
    ]);
  });
});
