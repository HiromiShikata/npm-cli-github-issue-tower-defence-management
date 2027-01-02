import 'fake-indexeddb/auto';
import { writeStoredConsoleLists } from './features/console/lib/consoleDeviceStore';

type PushEvent = { waitUntil: (promise: Promise<void>) => void };
type ServiceWorkerHarness = {
  addEventListener: (
    type: 'push' | 'notificationclick',
    listener: (event: never) => void,
  ) => void;
  fetch: (
    input: string,
    init?: RequestInit,
  ) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
  registration: {
    scope: string;
    showNotification: (
      title: string,
      options: NotificationOptions,
    ) => Promise<void>;
    getNotifications?: () => Promise<Array<{ close: () => void }>>;
  };
  clients: {
    matchAll: (options: {
      type: 'window';
      includeUncontrolled: boolean;
    }) => Promise<Array<{ url: string; focus: () => Promise<unknown> }>>;
    openWindow: (url: string) => Promise<unknown>;
  };
};

const installServiceWorker = (serviceWorker: ServiceWorkerHarness): void => {
  Object.defineProperty(globalThis, 'self', {
    configurable: true,
    value: {
      ...serviceWorker,
      registration: {
        ...serviceWorker.registration,
        getNotifications:
          serviceWorker.registration.getNotifications ?? (async () => []),
      },
    },
  });
};

const runPushEvent = async (
  fetchLists: ServiceWorkerHarness['fetch'],
  registration: ServiceWorkerHarness['registration'],
): Promise<{ waitedPromise: Promise<void> | undefined }> => {
  const listeners: Array<(event: PushEvent) => void> = [];
  const serviceWorker: ServiceWorkerHarness = {
    addEventListener: (type, listener) => {
      if (type === 'push') {
        listeners.push(listener as (event: PushEvent) => void);
      }
    },
    fetch: fetchLists,
    registration,
    clients: { matchAll: async () => [], openWindow: async () => undefined },
  };
  installServiceWorker(serviceWorker);
  jest.isolateModules(() => {
    require('./consolePush.serviceWorker');
  });
  let waitedPromise: Promise<void> | undefined;
  listeners[0]({
    waitUntil: (promise) => {
      waitedPromise = promise;
    },
  });
  return { waitedPromise };
};

it('closes the leftover console sync notifications before showing, then closes them 10 seconds after the push processing has finished', async () => {
  const events: string[] = [];
  const staleClose = jest.fn(() => events.push('close'));
  const showNotification = jest.fn(async () => {
    events.push('show');
  });
  const fetchLists = async () => {
    events.push('fetch');
    return {
      ok: true,
      json: async () => ({
        revision: 2,
        mode: 'full',
        tabs: {},
        removedTabs: [],
      }),
    };
  };
  const scheduled: Array<() => void> = [];
  const originalSetTimeout = globalThis.setTimeout;
  const setTimeoutSpy = jest
    .spyOn(globalThis, 'setTimeout')
    .mockImplementation(((callback: () => void, delay?: number) => {
      if (delay === 10_000) {
        scheduled.push(callback);
        return 0;
      }
      return originalSetTimeout(callback, delay);
    }) as typeof setTimeout);
  await writeStoredConsoleLists({ pjcode: 'project-a', revision: 1, tabs: {} });

  try {
    const { waitedPromise } = await runPushEvent(fetchLists, {
      scope: 'https://console.example.test/',
      showNotification,
      getNotifications: async () => {
        events.push('get');
        return [{ close: staleClose }];
      },
    });
    await waitedPromise;

    expect(events).toEqual(['get', 'close', 'fetch', 'show']);
    expect(scheduled).toHaveLength(1);

    scheduled[0]();
    await new Promise<void>((resolve) => originalSetTimeout(resolve, 0));

    expect(events).toEqual(['get', 'close', 'fetch', 'show', 'get', 'close']);
  } finally {
    setTimeoutSpy.mockRestore();
  }
});

it('closes the console sync notifications and keeps the failure when processing fails', async () => {
  const close = jest.fn();
  const showNotification = jest.fn(async () => undefined);
  const fetchFailing = async () => ({
    ok: false,
    json: async () => ({}),
  });
  await writeStoredConsoleLists({ pjcode: 'project-b', revision: 1, tabs: {} });

  const { waitedPromise } = await runPushEvent(fetchFailing, {
    scope: 'https://console.example.test/',
    showNotification,
    getNotifications: async () => [{ close }],
  });

  await expect(waitedPromise).rejects.toThrow();
  expect(showNotification).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});
