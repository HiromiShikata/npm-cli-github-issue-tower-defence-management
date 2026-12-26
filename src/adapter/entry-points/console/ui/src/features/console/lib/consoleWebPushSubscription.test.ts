import { subscribeConsoleWebPush } from './consoleWebPushSubscription';

const storage = (): Storage => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  clear: jest.fn(),
  key: jest.fn(),
  length: 0,
  removeItem: jest.fn(),
});

const pushSubscription = (applicationServerKey: ArrayBuffer | null) => ({
  options: { applicationServerKey },
  unsubscribe: jest.fn(async () => true),
  toJSON: () => ({
    endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
    keys: { p256dh: 'p256dh', auth: 'auth' },
  }),
});

describe('subscribeConsoleWebPush', () => {
  it('records the permission prompt before asking and subscribes after grant', async () => {
    const browserStorage = storage();
    const requestPermission = jest.fn(
      async () => 'granted' as NotificationPermission,
    );
    const subscribe = jest.fn(async () => pushSubscription(null));
    const saveSubscription = jest.fn(async () => undefined);

    await subscribeConsoleWebPush({
      vapidPublicKey: 'fake-public-key',
      notification: { permission: 'default', requestPermission },
      serviceWorkerReady: Promise.resolve({ pushManager: { subscribe } }),
      storage: browserStorage,
      saveSubscription,
    });

    expect(browserStorage.setItem).toHaveBeenCalledWith(
      'consoleWebPushPermissionAsked',
      'true',
    );
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true }),
    );
    expect(saveSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
      }),
    );
  });

  it('does not ask again after a denied permission', async () => {
    const browserStorage = storage();
    (browserStorage.getItem as jest.Mock).mockReturnValue('true');
    const requestPermission = jest.fn();
    const subscribe = jest.fn();

    await subscribeConsoleWebPush({
      vapidPublicKey: 'fake-public-key',
      notification: { permission: 'denied', requestPermission },
      serviceWorkerReady: Promise.resolve({ pushManager: { subscribe } }),
      storage: browserStorage,
      saveSubscription: jest.fn(async () => undefined),
    });

    expect(requestPermission).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('reuses a matching subscription and replaces one with a different application key', async () => {
    const browserStorage = storage();
    const currentSubscription = pushSubscription(
      new TextEncoder().encode('old').buffer,
    );
    const replacementSubscription = pushSubscription(null);
    const getSubscription = jest
      .fn()
      .mockResolvedValueOnce(currentSubscription)
      .mockResolvedValueOnce(replacementSubscription);
    const subscribe = jest.fn(async () => replacementSubscription);

    await subscribeConsoleWebPush({
      vapidPublicKey: 'new-key',
      notification: { permission: 'granted', requestPermission: jest.fn() },
      serviceWorkerReady: Promise.resolve({
        pushManager: { getSubscription, subscribe },
      }),
      storage: browserStorage,
      saveSubscription: jest.fn(async () => undefined),
    });

    expect(currentSubscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
  });
});
