import {
  awaitServiceWorkerControl,
  createImagePrefetcher,
} from './consoleImagePrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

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

describe('createImagePrefetcher shared request priority gate', () => {
  const imageUrls = [
    'https://github.com/user-attachments/assets/one',
    'https://github.com/user-attachments/assets/two',
    'https://github.com/user-attachments/assets/three',
    'https://github.com/user-attachments/assets/four',
    'https://github.com/user-attachments/assets/five',
    'https://github.com/user-attachments/assets/six',
  ];
  const markdownSources = (urls: string[]): string[] =>
    urls.map((url) => `![image](${url})`);
  const flushQueue = async (): Promise<void> => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };

  it('leaves speculative gate slots available while service worker control is pending', async () => {
    const controlGate = new Promise<void>(() => {});
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
    const prefetcher = createImagePrefetcher({
      gate,
      concurrency: imageUrls.length,
      buildProxyUrl: (src: string) => src,
      fetchImage: jest.fn<Promise<void>, [string, AbortSignal]>(),
      awaitServiceWorkerControl: () => controlGate,
    });

    prefetcher.enqueue('item-one', markdownSources(imageUrls.slice(0, 2)));
    prefetcher.enqueue('item-two', markdownSources(imageUrls.slice(2, 4)));
    prefetcher.enqueue('item-three', markdownSources(imageUrls.slice(4)));
    await flushQueue();

    const independentReleases = [
      gate.tryStartBackground(),
      gate.tryStartBackground(),
    ];

    expect(independentReleases.every((release) => release !== null)).toBe(true);
    for (const release of independentReleases) {
      release?.();
    }
  });

  it('does not fetch images while service worker control is pending', async () => {
    const controlGate = new Promise<void>(() => {});
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
    const fetchImage = jest
      .fn<Promise<void>, [string, AbortSignal]>()
      .mockResolvedValue(undefined);
    const prefetcher = createImagePrefetcher({
      gate,
      concurrency: imageUrls.length,
      buildProxyUrl: (src: string) => src,
      fetchImage,
      awaitServiceWorkerControl: () => controlGate,
    });

    prefetcher.enqueue('item-one', markdownSources(imageUrls.slice(0, 2)));
    prefetcher.enqueue('item-two', markdownSources(imageUrls.slice(2, 4)));
    prefetcher.enqueue('item-three', markdownSources(imageUrls.slice(4)));
    await flushQueue();

    expect(fetchImage).not.toHaveBeenCalled();
  });

  it('fetches every image after service worker control with the gate limit', async () => {
    let releaseControl!: () => void;
    const controlGate = new Promise<void>((resolve) => {
      releaseControl = resolve;
    });
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
    const calls: string[] = [];
    const pendingResolutions: Array<() => void> = [];
    let inFlight = 0;
    let maximumInFlight = 0;
    const fetchImage = jest
      .fn<Promise<void>, [string, AbortSignal]>()
      .mockImplementation(async (url: string) => {
        calls.push(url);
        inFlight += 1;
        maximumInFlight = Math.max(maximumInFlight, inFlight);
        await new Promise<void>((resolve) => pendingResolutions.push(resolve));
        inFlight -= 1;
      });
    const prefetcher = createImagePrefetcher({
      gate,
      concurrency: imageUrls.length,
      buildProxyUrl: (src: string) => src,
      fetchImage,
      awaitServiceWorkerControl: () => controlGate,
    });

    prefetcher.enqueue('item-one', markdownSources(imageUrls.slice(0, 2)));
    prefetcher.enqueue('item-two', markdownSources(imageUrls.slice(2, 4)));
    prefetcher.enqueue('item-three', markdownSources(imageUrls.slice(4)));
    await flushQueue();
    expect(fetchImage).not.toHaveBeenCalled();

    releaseControl();
    await flushQueue();

    while (calls.length < imageUrls.length) {
      pendingResolutions.shift()?.();
      await flushQueue();
    }
    for (const resolve of pendingResolutions.splice(0)) {
      resolve();
    }
    await flushQueue();

    expect(calls).toHaveLength(imageUrls.length);
    expect(new Set(calls)).toEqual(new Set(imageUrls));
    expect(fetchImage).toHaveBeenCalledTimes(imageUrls.length);
    expect(maximumInFlight).toBeLessThanOrEqual(2);
  });

  it.each([
    {
      name: 'omitted control option',
      awaitServiceWorkerControl: undefined,
    },
    {
      name: 'already resolved control option',
      awaitServiceWorkerControl: () => Promise.resolve(),
    },
  ])(
    '$name fetches images without waiting for control',
    async ({ awaitServiceWorkerControl }) => {
      const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
      const fetchImage = jest
        .fn<Promise<void>, [string, AbortSignal]>()
        .mockResolvedValue(undefined);
      const prefetcher = createImagePrefetcher({
        gate,
        concurrency: 1,
        buildProxyUrl: (src: string) => src,
        fetchImage,
        awaitServiceWorkerControl,
      });

      prefetcher.enqueue('item', markdownSources([imageUrls[0]]));
      await flushQueue();

      expect(fetchImage).toHaveBeenCalledTimes(1);
    },
  );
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
