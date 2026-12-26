import * as http from 'node:http';
import { Socket } from 'node:net';
import { handleConsoleWebPushSubscriptionRequest } from './consoleWebPushSubscriptionRequest';
import type { ConsoleWebPushSubscriptionStore } from './consoleWebPushSubscriptionStore';

const subscriptionKeys = { p256dh: 'p256dh', auth: 'auth' };

const requestInput = (body: unknown) => {
  const statuses: number[] = [];
  const store: ConsoleWebPushSubscriptionStore = {
    list: jest.fn(async () => []),
    save: jest.fn(async () => undefined),
    delete: jest.fn(async () => undefined),
  };
  return {
    statuses,
    store,
    input: {
      request: new http.IncomingMessage(new Socket()),
      response: new http.ServerResponse(new http.IncomingMessage(new Socket())),
      readBody: jest.fn(async () => JSON.stringify(body)),
      sendJson: jest.fn((_response, status: number) => {
        statuses.push(status);
      }),
      store,
      dataDirectory: '/data',
      projectCodes: ['project'],
      readLists: jest.fn(() => ({ kind: 'ok', body: { revision: 1 } })),
    },
  };
};

describe('handleConsoleWebPushSubscriptionRequest', () => {
  it.each([
    'https://example.com/x',
    'https://127.0.0.1/x',
    'https://169.254.169.254/latest',
    'https://10.0.0.1/x',
  ])('rejects an unapproved push endpoint: %s', async (endpoint) => {
    const { input, statuses } = requestInput({
      endpoint,
      keys: subscriptionKeys,
    });

    await handleConsoleWebPushSubscriptionRequest(input);

    expect(statuses).toEqual([400]);
  });

  it('rejects a subscription without a p256dh key', async () => {
    const { input, statuses } = requestInput({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { auth: 'auth' },
    });

    await handleConsoleWebPushSubscriptionRequest(input);

    expect(statuses).toEqual([400]);
  });

  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
  ])('accepts an approved push endpoint: %s', async (endpoint) => {
    const { input, statuses } = requestInput({
      endpoint,
      keys: subscriptionKeys,
    });

    await handleConsoleWebPushSubscriptionRequest(input);

    expect(statuses).toEqual([200]);
  });
});
