export const CONSOLE_WEB_PUSH_PERMISSION_ASKED_KEY =
  'consoleWebPushPermissionAsked';
export { enableConsoleWebPush } from './consoleWebPushState';

type ConsoleWebPushSubscription = {
  options: { applicationServerKey: ArrayBuffer | ArrayBufferView | null };
  unsubscribe: () => Promise<boolean>;
  toJSON: () => PushSubscriptionJSON;
};
type ConsoleWebPushManager = {
  getSubscription?: () => Promise<ConsoleWebPushSubscription | null>;
  subscribe: (
    options: PushSubscriptionOptionsInit,
  ) => Promise<ConsoleWebPushSubscription>;
};

export const subscribeConsoleWebPush = async (input: {
  vapidPublicKey: string;
  notification: Pick<typeof Notification, 'permission' | 'requestPermission'>;
  serviceWorkerReady: Promise<{ pushManager: ConsoleWebPushManager }>;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  saveSubscription: (subscription: PushSubscriptionJSON) => Promise<void>;
}): Promise<void> => {
  let permission = input.notification.permission;
  const permissionAsked = input.storage.getItem(
    CONSOLE_WEB_PUSH_PERMISSION_ASKED_KEY,
  );
  if (
    input.notification.permission === 'default' &&
    (permissionAsked === null || permissionAsked === undefined)
  ) {
    input.storage.setItem(CONSOLE_WEB_PUSH_PERMISSION_ASKED_KEY, 'true');
    permission = await input.notification.requestPermission();
  }
  if (permission !== 'granted') return;
  const registration = await input.serviceWorkerReady;
  const current = (await registration.pushManager.getSubscription?.()) ?? null;
  const normalizedKey = input.vapidPublicKey
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const paddedKey = normalizedKey.padEnd(
    Math.ceil(normalizedKey.length / 4) * 4,
    '=',
  );
  const key = Uint8Array.from(atob(paddedKey), (character) =>
    character.charCodeAt(0),
  );
  if (current !== null) {
    const currentKey = current.options.applicationServerKey;
    const currentKeyBytes =
      currentKey === null
        ? null
        : ArrayBuffer.isView(currentKey)
          ? new Uint8Array(
              currentKey.buffer,
              currentKey.byteOffset,
              currentKey.byteLength,
            )
          : new Uint8Array(currentKey);
    if (
      currentKeyBytes !== null &&
      currentKeyBytes.toString() === new Uint8Array(key).toString()
    ) {
      await input.saveSubscription(current.toJSON());
      return;
    }
    await current.unsubscribe();
  }
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });
  await input.saveSubscription(subscription.toJSON());
};
