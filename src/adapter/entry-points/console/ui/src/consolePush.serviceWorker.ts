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
// The push handler ends while its notification is still shown, which Chrome counts as a visible push.
// The notifications are closed after the handler ends, outside waitUntil; when the worker stops first,
// the next push or opening the console closes them.
const CONSOLE_SYNC_NOTIFICATION_CLOSE_DELAY_MS = 10_000;

const warnWhenCloseFails = (message: string) => (error: unknown) => {
  console.warn(message, error);
};

self.addEventListener('push', (event) => {
  const handled = closeConsoleSyncNotifications(self.registration)
    .catch(warnWhenCloseFails('Closing leftover console sync notifications failed:'))
    .then(() =>
      handleConsolePush({
        indexedDb: indexedDB,
        fetch: self.fetch.bind(self),
        showNotification: self.registration.showNotification.bind(
          self.registration,
        ),
      }),
    );
  event.waitUntil(handled);
  const closeAfterDelay = () => {
    setTimeout(() => {
      closeConsoleSyncNotifications(self.registration).catch(
        warnWhenCloseFails('Closing the console sync notifications failed:'),
      );
    }, CONSOLE_SYNC_NOTIFICATION_CLOSE_DELAY_MS);
  };
  handled.then(closeAfterDelay, closeAfterDelay);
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
