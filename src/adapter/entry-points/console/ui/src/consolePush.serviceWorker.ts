import { handleConsolePush } from './features/console/lib/consolePushSync';

declare const self: {
  addEventListener: (
    type: 'push',
    listener: (event: { waitUntil: (promise: Promise<void>) => void }) => void,
  ) => void;
  fetch: typeof fetch;
  registration: ServiceWorkerRegistration;
};
self.addEventListener('push', (event) => {
  event.waitUntil(
    handleConsolePush({
      indexedDb: indexedDB,
      fetch: self.fetch.bind(self),
      showNotification: self.registration.showNotification.bind(
        self.registration,
      ),
    }),
  );
});
