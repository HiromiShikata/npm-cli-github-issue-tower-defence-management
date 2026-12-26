import { createConsoleWebPushSend } from './consoleWebPushSend';
import type { ConsoleWebPushOptions } from './consoleWebPushOptions';
import type { PushSubscription, RequestOptions } from 'web-push';

jest.mock('web-push', () => ({
  setVapidDetails: jest.fn(),
  sendNotification: jest.fn(async () => undefined),
}));

describe('createConsoleWebPushSend', () => {
  it('configures VAPID and sends a high-urgency bounded notification', async () => {
    const webPush = jest.mocked(
      jest.requireMock<typeof import('web-push')>('web-push'),
    );
    let capturedSubscription: PushSubscription | undefined;
    let capturedPayload: string | Buffer | null | undefined;
    let capturedRequestOptions: RequestOptions | undefined;
    webPush.sendNotification.mockImplementation(
      (
        subscription,
        payload,
        requestOptions: RequestOptions | undefined,
      ) => {
        capturedSubscription = subscription;
        capturedPayload = payload;
        capturedRequestOptions = requestOptions;
        return Promise.resolve({ statusCode: 201, body: '', headers: {} });
      },
    );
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
    expect(capturedSubscription).toEqual({
      endpoint: 'https://push.example/subscription',
      keys: { p256dh: 'fake-p256dh', auth: 'fake-auth' },
    });
    expect(capturedPayload).toBe('42');
    expect(capturedRequestOptions?.urgency).toBe('high');
    expect(capturedRequestOptions?.topic).toEqual(expect.any(String));
    expect(capturedRequestOptions?.TTL).toBeGreaterThan(0);
  });
});
