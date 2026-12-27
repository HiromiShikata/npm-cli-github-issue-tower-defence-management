import { createImagePrefetcher } from './consoleImagePrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

describe('createImagePrefetcher foreground media holds', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('aborts in-flight image prefetches and requeues them while a media hold is active', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const signals: AbortSignal[] = [];
    const requests: Array<{
      resolve: () => void;
      reject: (error: unknown) => void;
    }> = [];
    const fetchImage = jest
      .fn<Promise<void>, [string, AbortSignal]>()
      .mockImplementation((_url, signal) => {
        signals.push(signal);
        return new Promise<void>((resolve, reject) => {
          requests.push({ resolve, reject });
          signal.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        });
      });
    const prefetcher = createImagePrefetcher({
      gate,
      concurrency: 1,
      buildProxyUrl: (src: string) => src,
      fetchImage,
    });

    prefetcher.enqueue('detail', [
      '![image](https://github.com/user-attachments/assets/image)',
    ]);
    await Promise.resolve();
    expect(fetchImage).toHaveBeenCalledTimes(1);

    const endMediaHold = gate.beginForegroundMedia();

    expect(signals[0].aborted).toBe(true);
    expect(prefetcher.pendingCount()).toBe(1);

    endMediaHold();
    await Promise.resolve();
    expect(fetchImage).toHaveBeenCalledTimes(2);

    requests[1].resolve();
    await Promise.resolve();
  });

  it.each([
    { name: 'without a gate', gate: undefined },
    {
      name: 'with an idle gate',
      gate: createConsoleRequestPriorityGate({ backgroundLimit: 1 }),
    },
  ])('keeps existing prefetch startup behaviour $name', async ({ gate }) => {
    const fetchImage = jest
      .fn<Promise<void>, [string, AbortSignal]>()
      .mockResolvedValue(undefined);
    const prefetcher = createImagePrefetcher({
      gate,
      concurrency: 1,
      buildProxyUrl: (src: string) => src,
      fetchImage,
    });

    prefetcher.enqueue('detail', [
      '![image](https://github.com/user-attachments/assets/image)',
    ]);
    await Promise.resolve();

    expect(fetchImage).toHaveBeenCalledTimes(1);
  });
});
