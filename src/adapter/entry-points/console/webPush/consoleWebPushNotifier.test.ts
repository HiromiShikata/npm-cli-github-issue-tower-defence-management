import {
  CONSOLE_WEB_PUSH_MIN_INTERVAL_MS,
  notifyConsoleWebPushSubscriptions,
} from './consoleWebPushNotifier';
import type {
  ConsoleWebPushSubscriptionRecord,
  ConsoleWebPushSubscriptionStore,
} from './consoleWebPushSubscriptionStore';

const subscription = (endpoint: string): ConsoleWebPushSubscriptionRecord => ({
  endpoint,
  keys: { p256dh: 'p256dh', auth: 'auth' },
  lastSentRevision: 1,
  lastSentAt: null,
});

const storeFor = (records: ConsoleWebPushSubscriptionRecord[]) => {
  const current = [...records];
  const store: ConsoleWebPushSubscriptionStore = {
    list: jest.fn(async () => current.map((record) => ({ ...record }))),
    save: jest.fn(async (record) => {
      const index = current.findIndex(
        (existing) => existing.endpoint === record.endpoint,
      );
      if (index >= 0) current[index] = record;
      else current.push(record);
    }),
    delete: jest.fn(async (endpoint) => {
      const index = current.findIndex((record) => record.endpoint === endpoint);
      if (index >= 0) current.splice(index, 1);
    }),
  };
  return { store, current };
};

describe('notifyConsoleWebPushSubscriptions', () => {
  it('sends the decimal revision and records the successful send time', async () => {
    const { store } = storeFor([
      subscription('https://fcm.googleapis.com/fcm/send/one'),
    ]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentRevision: 2,
      send,
      now: () => 100_000,
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://fcm.googleapis.com/fcm/send/one',
      }),
      '2',
    );
    expect(store.save).toHaveBeenCalledWith({
      ...subscription('https://fcm.googleapis.com/fcm/send/one'),
      lastSentRevision: 2,
      lastSentAt: 100_000,
    });
  });

  it('sends when another project advanced after the last push, even though the newest project did not change', async () => {
    const record = {
      ...subscription('https://fcm.googleapis.com/fcm/send/one'),
      lastSentRevision: 12,
      lastSentAt: null,
    };
    const { store } = storeFor([record]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentRevision: 13,
      send,
      now: () => 100_000,
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://fcm.googleapis.com/fcm/send/one',
      }),
      '13',
    );
  });

  it.each([
    { name: 'same revision', revision: 1, lastSentAt: null },
    {
      name: 'inside the interval',
      revision: 2,
      lastSentAt: 100_000,
    },
  ])('does not send for $name', async ({ revision, lastSentAt }) => {
    const record = {
      ...subscription('https://fcm.googleapis.com/fcm/send/one'),
      lastSentAt,
    };
    const { store } = storeFor([record]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentRevision: revision,
      send,
      now: () => 100_000 + CONSOLE_WEB_PUSH_MIN_INTERVAL_MS - 1,
    });

    expect(send).not.toHaveBeenCalled();
  });

  it('defers a changed revision until the interval elapses', async () => {
    const record = {
      ...subscription('https://fcm.googleapis.com/fcm/send/one'),
      lastSentRevision: 1,
      lastSentAt: 100_000,
    };
    const { store } = storeFor([record]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentRevision: 2,
      send,
      now: () => 100_000 + CONSOLE_WEB_PUSH_MIN_INTERVAL_MS,
    });

    expect(send).toHaveBeenCalledWith(expect.anything(), '2');
  });

  it.each([404, 410])(
    'deletes a subscription rejected with %i',
    async (statusCode) => {
      const { store, current } = storeFor([
        subscription('https://fcm.googleapis.com/fcm/send/one'),
      ]);
      const error = Object.assign(new Error('push rejected'), { statusCode });

      await notifyConsoleWebPushSubscriptions({
        store,
        currentRevision: 2,
        send: jest.fn(async () => {
          throw error;
        }),
        now: () => 100_000,
      });

      expect(current).toHaveLength(0);
      expect(store.delete).toHaveBeenCalledWith(
        'https://fcm.googleapis.com/fcm/send/one',
      );
    },
  );

  it('keeps other failures, records the attempt, continues, and rejects with an aggregate error', async () => {
    const { store, current } = storeFor([
      subscription('https://fcm.googleapis.com/fcm/send/one'),
      subscription('https://fcm.googleapis.com/fcm/send/two'),
    ]);
    const send = jest
      .fn()
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce(undefined);

    await expect(
      notifyConsoleWebPushSubscriptions({
        store,
        currentRevision: 2,
        send,
        now: () => 100_000,
      }),
    ).rejects.toBeInstanceOf(AggregateError);

    expect(send).toHaveBeenCalledTimes(2);
    expect(current).toHaveLength(2);
    expect(store.save).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://fcm.googleapis.com/fcm/send/one',
        lastSentRevision: 1,
        lastSentAt: 100_000,
      }),
    );
  });
});
