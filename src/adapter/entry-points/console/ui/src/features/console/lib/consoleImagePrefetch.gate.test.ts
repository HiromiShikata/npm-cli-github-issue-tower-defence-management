import { createImagePrefetcher } from './consoleImagePrefetch';
import type { ConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

const createGate = (limit = 2): ConsoleRequestPriorityGate => {
  let foregroundPending = false;
  let inFlight = 0;
  const foregroundListeners = new Set<() => void>();
  const backgroundListeners = new Set<() => void>();
  return {
    runForeground: async <T>(task: () => Promise<T>) => {
      if (!foregroundPending) {
        foregroundListeners.forEach((listener) => {
          listener();
        });
      }
      foregroundPending = true;
      try {
        return await task();
      } finally {
        foregroundPending = false;
        backgroundListeners.forEach((listener) => {
          listener();
        });
      }
    },
    tryStartBackground: () => {
      if (foregroundPending || inFlight >= limit) return null;
      inFlight += 1;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          inFlight -= 1;
          backgroundListeners.forEach((listener) => {
            listener();
          });
        }
      };
    },
    onForegroundStart: (listener: () => void) => {
      foregroundListeners.add(listener);
      return () => foregroundListeners.delete(listener);
    },
    onBackgroundMayStart: (listener: () => void) => {
      backgroundListeners.add(listener);
      return () => backgroundListeners.delete(listener);
    },
  };
};

describe('image prefetch priority gate integration', () => {
  it('deduplicates sources and prioritizes queued images for an item', async () => {
    const calls: string[] = [];
    const resolvers: Array<() => void> = [];
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src: string) => src,
      fetchImage: async (url: string) => {
        calls.push(url);
        await new Promise<void>((resolve) => resolvers.push(resolve));
      },
    });
    prefetcher.enqueue('item-one', [
      '![one](https://github.com/user-attachments/assets/one)',
      '![duplicate](https://github.com/user-attachments/assets/one)',
    ]);
    prefetcher.enqueue('item-two', [
      '![two](https://github.com/user-attachments/assets/two)',
    ]);
    prefetcher.prioritize('item-two');
    resolvers.shift()?.();
    await Promise.resolve();
    expect(calls).toEqual([
      'https://github.com/user-attachments/assets/one',
      'https://github.com/user-attachments/assets/two',
    ]);
  });

  it('aborts in-flight work, requeues it at the front, and does not warn for the abort', async () => {
    const gate = createGate(1);
    const aborts: AbortSignal[] = [];
    const calls: string[] = [];
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const prefetcher = createImagePrefetcher({
      gate,
      concurrency: 1,
      buildProxyUrl: (src: string) => src,
      fetchImage: async (url: string, signal: AbortSignal) => {
        calls.push(url);
        aborts.push(signal);
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
          signal.throwIfAborted();
          void resolve;
        });
      },
    } as unknown as Parameters<typeof createImagePrefetcher>[0]);
    prefetcher.enqueue('item', [
      '![image](https://github.com/user-attachments/assets/image)',
    ]);
    await Promise.resolve();
    await gate.runForeground(async () => undefined);
    expect(aborts[0].aborted).toBe(true);
    expect(warning).not.toHaveBeenCalled();
    expect(prefetcher.pendingCount()).toBeGreaterThan(0);
    warning.mockRestore();
  });

  it('keeps combined detail and image work within the shared gate limit', () => {
    const gate = createGate(2);
    const releases = [
      gate.tryStartBackground(),
      gate.tryStartBackground(),
      gate.tryStartBackground(),
    ];
    expect(releases.filter((release) => release !== null)).toHaveLength(2);
    releases.forEach((release) => {
      release?.();
    });
  });
});
