import webPush from 'web-push';
import type { RequestOptions } from 'web-push';
import type { ConsoleWebPushOptions } from './consoleWebPushOptions';
import type { ConsoleWebPushSend } from './consoleWebPushNotifier';

export const createConsoleWebPushSend = (
  options: ConsoleWebPushOptions,
): ConsoleWebPushSend => {
  webPush.setVapidDetails(
    options.vapidSubject,
    options.vapidPublicKey,
    options.vapidPrivateKey,
  );
  const requestOptions: RequestOptions & { ttl: number } = {
    urgency: 'high',
    topic: 'tdpm-console-sync',
    TTL: 300,
    ttl: 300,
  };
  return (subscription, payload) =>
    webPush
      .sendNotification(subscription, payload, requestOptions)
      .then(() => undefined);
};
