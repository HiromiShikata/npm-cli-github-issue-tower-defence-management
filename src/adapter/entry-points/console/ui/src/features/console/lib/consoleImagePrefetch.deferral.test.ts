import { createImagePrefetcher } from './consoleImagePrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

describe('image prefetch deferral behind item detail prefetch', () => {
  it('starts no image request while it is deferred and starts once the gate wakes it afterwards', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
    const requested: string[] = [];
    let deferred = true;
    const prefetcher = createImagePrefetcher({
      gate,
      concurrency: 2,
      buildProxyUrl: (src: string) => src,
      fetchImage: async (url: string) => {
        requested.push(url);
      },
      deferWhile: () => deferred,
    });

    prefetcher.enqueue('item', [
      '![one](https://github.com/user-attachments/assets/one)',
    ]);
    const requestedWhileDeferred = [...requested];
    deferred = false;
    gate.tryStartBackground()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect({ requestedWhileDeferred, requested }).toEqual({
      requestedWhileDeferred: [],
      requested: ['https://github.com/user-attachments/assets/one'],
    });
  });
});
