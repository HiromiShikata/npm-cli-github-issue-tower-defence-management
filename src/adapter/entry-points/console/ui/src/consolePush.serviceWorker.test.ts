import 'fake-indexeddb/auto';
import { writeStoredConsoleLists } from './features/console/lib/consoleDeviceStore';
import { CONSOLE_PUSH_NOTIFICATION_TAG } from './features/console/lib/consolePushSync';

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
    getNotifications?: (options: {
      tag: string;
    }) => Promise<Array<{ close: () => void }>>;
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

it('registers a push listener that shows one silent replacement notification', async () => {
  const fetchLists = async () => ({
    ok: true,
    json: async () => ({
      revision: 2,
      mode: 'full',
      tabs: {},
      removedTabs: [],
    }),
  });
  const showNotification = jest.fn(async () => undefined);
  const listeners: Array<(event: PushEvent) => void> = [];
  const serviceWorker: ServiceWorkerHarness = {
    addEventListener: (type, listener) => {
      if (type === 'push')
        listeners.push(listener as (event: PushEvent) => void);
    },
    fetch: fetchLists,
    registration: { scope: 'https://console.example.test/', showNotification },
    clients: { matchAll: async () => [], openWindow: async () => undefined },
  };
  installServiceWorker(serviceWorker);
  await writeStoredConsoleLists({ pjcode: 'project-a', revision: 1, tabs: {} });

  jest.isolateModules(() => {
    require('./consolePush.serviceWorker');
  });

  expect(listeners).toHaveLength(1);
  let waitedPromise: Promise<void> | undefined;
  listeners[0]({
    waitUntil: (promise) => {
      waitedPromise = promise;
    },
  });
  await waitedPromise;

  expect(showNotification).toHaveBeenCalledTimes(1);
  expect(showNotification).toHaveBeenCalledWith('TDPM console', {
    tag: CONSOLE_PUSH_NOTIFICATION_TAG,
    silent: true,
    body: 'Open the console to see the lists.',
  });
});

it('registers a notificationclick listener that focuses the open console or opens it', async () => {
  const focus = jest.fn(async () => undefined);
  const openWindow = jest.fn(async () => undefined);
  const listeners: Array<
    (event: {
      notification: { close: () => void };
      waitUntil: (promise: Promise<void>) => void;
    }) => void
  > = [];
  const serviceWorker: ServiceWorkerHarness = {
    addEventListener: (type, listener) => {
      if (type === 'notificationclick')
        listeners.push(
          listener as (event: {
            notification: { close: () => void };
            waitUntil: (promise: Promise<void>) => void;
          }) => void,
        );
    },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    registration: {
      scope: 'https://console.example.test/',
      showNotification: async () => undefined,
    },
    clients: {
      matchAll: async () => [
        { url: 'https://console.example.test/projects/p', focus },
      ],
      openWindow,
    },
  };
  installServiceWorker(serviceWorker);

  jest.isolateModules(() => {
    require('./consolePush.serviceWorker');
  });

  expect(listeners).toHaveLength(1);
  const close = jest.fn();
  let waitedPromise: Promise<void> | undefined;
  listeners[0]({
    notification: { close },
    waitUntil: (promise) => {
      waitedPromise = promise;
    },
  });
  await waitedPromise;

  expect(close).toHaveBeenCalledTimes(1);
  expect(focus).toHaveBeenCalledTimes(1);
  expect(openWindow).not.toHaveBeenCalled();
});

const runPushEvent = async (
  fetchLists: ServiceWorkerHarness['fetch'],
  registration: ServiceWorkerHarness['registration'],
): Promise<{ waitedPromise: Promise<void> | undefined }> => {
  const listeners: Array<(event: PushEvent) => void> = [];
  const serviceWorker: ServiceWorkerHarness = {
    addEventListener: (type, listener) => {
      if (type === 'push')
        listeners.push(listener as (event: PushEvent) => void);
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

it('closes the console sync notifications only after the push processing has finished', async () => {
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
  await writeStoredConsoleLists({ pjcode: 'project-a', revision: 1, tabs: {} });

  const { waitedPromise } = await runPushEvent(fetchLists, {
    scope: 'https://console.example.test/',
    showNotification,
    getNotifications: async ({ tag }) => {
      events.push(`get:${tag}`);
      return [{ close: staleClose }];
    },
  });
  await waitedPromise;

  expect(events).toEqual([
    'fetch',
    'show',
    `get:${CONSOLE_PUSH_NOTIFICATION_TAG}`,
    'close',
  ]);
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
