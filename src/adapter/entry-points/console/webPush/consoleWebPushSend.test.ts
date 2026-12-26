import { createConsoleWebPushSend } from './consoleWebPushSend';
import type { ConsoleWebPushOptions } from './consoleWebPushOptions';

jest.mock('web-push', () => ({
  setVapidDetails: jest.fn(),
  sendNotification: jest.fn(async () => undefined),
}));

describe('createConsoleWebPushSend', () => {
  it('configures VAPID and sends a high-urgency bounded notification', async () => {
    const webPush = jest.requireMock('web-push') as {
      setVapidDetails: jest.Mock;
      sendNotification: jest.Mock;
    };
    const options: ConsoleWebPushOptions = {
      vapidPublicKey: 'fake-public-key',
      vapidPrivateKey: 'fake-private-key',
      vapidSubject: 'mailto:test@example.com',
    };
    const send = createConsoleWebPushSend(options);

    await send(
      {
        endpoint: 'https://push.example/subscription',
        keys: { p256dh: 'fake-p256dh', auth: 'fake-auth' },
      },
      '42',
    );

    expect(webPush.setVapidDetails).toHaveBeenCalledWith(
      options.vapidSubject,
      options.vapidPublicKey,
      options.vapidPrivateKey,
    );
    expect(webPush.sendNotification).toHaveBeenCalledWith(
      {
        endpoint: 'https://push.example/subscription',
        keys: { p256dh: 'fake-p256dh', auth: 'fake-auth' },
      },
      '42',
      expect.objectContaining({ urgency: 'high', topic: expect.any(String) }),
    );
    const requestOptions = webPush.sendNotification.mock.calls[0][2];
    expect(requestOptions.ttl).toBeGreaterThan(0);
  });
});
