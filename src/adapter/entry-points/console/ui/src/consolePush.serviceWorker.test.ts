import 'fake-indexeddb/auto';
import { writeStoredConsoleLists } from './features/console/lib/consoleDeviceStore';
import { CONSOLE_PUSH_NOTIFICATION_TAG } from './features/console/lib/consolePushSync';

type PushEvent = { waitUntil: (promise: Promise<void>) => void };

type ServiceWorkerHarness = {
  addEventListener: (
    type: 'push',
    listener: (event: PushEvent) => void,
  ) => void;
  fetch: (
    input: string,
    init?: RequestInit,
  ) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
  registration: {
    showNotification: (
      title: string,
      options: NotificationOptions,
    ) => Promise<void>;
  };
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
    addEventListener: (_type, listener) => listeners.push(listener),
    fetch: fetchLists,
    registration: { showNotification },
  };
  Object.defineProperty(globalThis, 'self', {
    configurable: true,
    value: serviceWorker,
  });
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
