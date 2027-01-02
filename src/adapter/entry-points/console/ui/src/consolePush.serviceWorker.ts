import {
  closeConsoleSyncNotifications,
  handleConsoleNotificationClick,
  handleConsolePush,
} from './features/console/lib/consolePushSync';

type PushEvent = { waitUntil: (promise: Promise<void>) => void };
type NotificationClickEvent = {
  notification: { close: () => void };
  waitUntil: (promise: Promise<void>) => void;
};

declare const self: {
  addEventListener: {
    (type: 'push', listener: (event: PushEvent) => void): void;
    (
      type: 'notificationclick',
      listener: (event: NotificationClickEvent) => void,
    ): void;
  };
  fetch: typeof fetch;
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll: (options: {
      type: 'window';
      includeUncontrolled: boolean;
    }) => Promise<Array<{ url: string; focus: () => Promise<unknown> }>>;
    openWindow: (url: string) => Promise<unknown>;
  };
};
self.addEventListener('push', (event) => {
  event.waitUntil(
    handleConsolePush({
      indexedDb: indexedDB,
      fetch: self.fetch.bind(self),
      showNotification: self.registration.showNotification.bind(
        self.registration,
      ),
    }).finally(() => closeConsoleSyncNotifications(self.registration)),
  );
});
self.addEventListener('notificationclick', (event) => {
  event.waitUntil(
    handleConsoleNotificationClick({
      notification: event.notification,
      scope: self.registration.scope,
      clients: self.clients,
      openWindow: (url) => self.clients.openWindow(url),
    }),
  );
});
