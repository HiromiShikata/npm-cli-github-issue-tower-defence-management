import webPush from 'web-push';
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
  const requestOptions = {
    urgency: 'high',
    topic: 'tdpm-console-sync',
    TTL: 86400,
  } as const;
  return (subscription, payload) =>
    webPush
      .sendNotification(subscription, payload, requestOptions)
      .then(() => undefined);
};
