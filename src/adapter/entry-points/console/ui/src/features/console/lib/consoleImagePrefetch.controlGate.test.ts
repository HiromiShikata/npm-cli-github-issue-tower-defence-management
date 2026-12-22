import {
  awaitServiceWorkerControl,
  createImagePrefetcher,
} from './consoleImagePrefetch';

describe('createImagePrefetcher service worker control gate', () => {
  it.each([
    ['omitted', undefined],
    ['already resolved', () => Promise.resolve()],
  ])('%s control gate starts image fetching', async (_name, controlGate) => {
    const fetchImage = jest
      .fn<Promise<void>, [string, AbortSignal]>()
      .mockResolvedValue(undefined);
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src: string) => src,
      fetchImage,
      awaitServiceWorkerControl: controlGate,
    });

    prefetcher.enqueue('item', [
      '![image](https://github.com/user-attachments/assets/image)',
    ]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(fetchImage).toHaveBeenCalledTimes(1);
    expect(fetchImage).toHaveBeenCalledWith(
      'https://github.com/user-attachments/assets/image',
      expect.any(AbortSignal),
    );
  });

  it('defers image fetching until the service worker becomes controlled', async () => {
    let releaseControl!: () => void;
    const controlGate = new Promise<void>((resolve) => {
      releaseControl = resolve;
    });
    const fetchImage = jest
      .fn<Promise<void>, [string, AbortSignal]>()
      .mockResolvedValue(undefined);
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src: string) => src,
      fetchImage,
      awaitServiceWorkerControl: () => controlGate,
    });

    prefetcher.enqueue('item', [
      '![image](https://github.com/user-attachments/assets/image)',
    ]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(fetchImage).not.toHaveBeenCalled();

    releaseControl();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(fetchImage).toHaveBeenCalledTimes(1);
  });
});

type FakeServiceWorker = {
  controller: object | null;
  addEventListener: (type: string, listener: () => void) => void;
  dispatchEvent: (event: Event) => boolean;
};

const createFakeServiceWorker = (
  controller: object | null,
): FakeServiceWorker => {
  const listeners = new Map<string, Set<() => void>>();
  return {
    controller,
    addEventListener: (type, listener) => {
      const typeListeners = listeners.get(type) ?? new Set<() => void>();
      typeListeners.add(listener);
      listeners.set(type, typeListeners);
    },
    dispatchEvent: (event) => {
      for (const listener of listeners.get(event.type) ?? []) listener();
      return true;
    },
  };
};

describe('awaitServiceWorkerControl', () => {
  it.each([
    {
      name: 'navigator has no serviceWorker property',
      serviceWorker: undefined,
      pendingBeforeControllerChange: false,
    },
    {
      name: 'service worker already has a controller',
      serviceWorker: createFakeServiceWorker({}),
      pendingBeforeControllerChange: false,
    },
    {
      name: 'service worker has no controller yet',
      serviceWorker: createFakeServiceWorker(null),
      pendingBeforeControllerChange: true,
    },
  ])('$name', async ({ serviceWorker, pendingBeforeControllerChange }) => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'serviceWorker',
    );
    try {
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: serviceWorker,
      });
      if (serviceWorker === undefined)
        Reflect.deleteProperty(navigator, 'serviceWorker');

      let settled = false;
      const controlPromise = awaitServiceWorkerControl().then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(!pendingBeforeControllerChange);

      if (pendingBeforeControllerChange) {
        serviceWorker?.dispatchEvent(new Event('controllerchange'));
        await controlPromise;
        expect(settled).toBe(true);
      } else {
        await controlPromise;
      }
    } finally {
      if (originalDescriptor === undefined) {
        Reflect.deleteProperty(navigator, 'serviceWorker');
      } else {
        Object.defineProperty(navigator, 'serviceWorker', originalDescriptor);
      }
    }
  });
});
