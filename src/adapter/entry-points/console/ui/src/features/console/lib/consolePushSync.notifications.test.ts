import {
  closeConsoleSyncNotifications,
  closeConsoleSyncNotificationsWhenReady,
} from './consolePushSync';

type NotificationRegistration = Parameters<
  typeof closeConsoleSyncNotifications
>[0];

it('closes every notification of the registration, including the one Chrome shows itself', async () => {
  const firstClose = jest.fn();
  const secondClose = jest.fn();
  const getNotifications = jest.fn(async () => [
    { close: firstClose },
    { close: secondClose },
  ]);
  const registration: NotificationRegistration = { getNotifications };

  await closeConsoleSyncNotifications(registration);

  expect(getNotifications).toHaveBeenCalledWith();
  expect(firstClose).toHaveBeenCalledTimes(1);
  expect(secondClose).toHaveBeenCalledTimes(1);
});

it('does nothing when no console sync notification is shown', async () => {
  const registration: NotificationRegistration = {
    getNotifications: async () => [],
  };

  await expect(
    closeConsoleSyncNotifications(registration),
  ).resolves.toBeUndefined();
});

it('rejects when the notifications cannot be read, so the failure is not hidden', async () => {
  const registration: NotificationRegistration = {
    getNotifications: async () => {
      throw new Error('notification lookup failed');
    },
  };

  await expect(closeConsoleSyncNotifications(registration)).rejects.toThrow(
    'notification lookup failed',
  );
});

it('closes the notifications once the service worker registration is ready', async () => {
  const close = jest.fn();
  const registration: NotificationRegistration = {
    getNotifications: async () => [{ close }],
  };

  await closeConsoleSyncNotificationsWhenReady(Promise.resolve(registration));

  expect(close).toHaveBeenCalledTimes(1);
});
