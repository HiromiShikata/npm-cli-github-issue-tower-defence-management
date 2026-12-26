import * as http from 'node:http';
import { Socket } from 'node:net';
import { handleConsoleWebPushSubscriptionRequest } from './consoleWebPushSubscriptionRequest';
import type {
  ConsoleWebPushSubscriptionRecord,
  ConsoleWebPushSubscriptionStore,
} from './consoleWebPushSubscriptionStore';

const subscriptionKeys = { p256dh: 'p256dh', auth: 'auth' };

const requestInput = (
  body: unknown,
  records: ConsoleWebPushSubscriptionRecord[] = [],
) => {
  const statuses: number[] = [];
  const store: ConsoleWebPushSubscriptionStore = {
    list: jest.fn(async () => records),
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
    ['p256dh', { p256dh: 'x'.repeat(129), auth: 'auth' }],
    ['auth', { p256dh: 'p256dh', auth: 'x'.repeat(65) }],
  ])(
    'rejects a subscription when the %s key exceeds its maximum length',
    async (_key, keys) => {
      const { input, statuses, store } = requestInput({
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        keys,
      });

      await handleConsoleWebPushSubscriptionRequest(input);

      expect(statuses).toEqual([400]);
      expect(store.save).not.toHaveBeenCalled();
    },
  );

  it('rejects a new subscription when 100 subscriptions are already stored', async () => {
    const records = Array.from({ length: 100 }, (_, index) => ({
      endpoint: `https://fcm.googleapis.com/fcm/send/stored-${index}`,
      keys: subscriptionKeys,
      lastSentRevision: 1,
      lastSentAt: null,
    }));
    const { input, statuses, store } = requestInput(
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/new',
        keys: subscriptionKeys,
      },
      records,
    );

    await handleConsoleWebPushSubscriptionRequest(input);

    expect(statuses).toEqual([429]);
    expect(store.save).not.toHaveBeenCalled();
  });

  it('accepts a subscription that re-registers an endpoint when 100 are already stored', async () => {
    const endpoint = 'https://fcm.googleapis.com/fcm/send/stored-0';
    const records = [
      {
        endpoint,
        keys: subscriptionKeys,
        lastSentRevision: 1,
        lastSentAt: null,
      },
      ...Array.from({ length: 99 }, (_, index) => ({
        endpoint: `https://fcm.googleapis.com/fcm/send/stored-${index + 1}`,
        keys: subscriptionKeys,
        lastSentRevision: 1,
        lastSentAt: null,
      })),
    ];
    const { input, statuses, store } = requestInput(
      { endpoint, keys: subscriptionKeys },
      records,
    );

    await handleConsoleWebPushSubscriptionRequest(input);

    expect(statuses).toEqual([200]);
    expect(store.save).toHaveBeenCalledTimes(1);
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
