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
  lastSentFingerprint: 'previously-sent',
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

const endpointOne = 'https://fcm.googleapis.com/fcm/send/one';

describe('notifyConsoleWebPushSubscriptions', () => {
  it('sends the owner-acted fingerprint and records it with the successful send time', async () => {
    const { store } = storeFor([subscription(endpointOne)]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprint: 'changed',
      send,
      now: () => 100_000,
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: endpointOne }),
      'changed',
    );
    expect(store.save).toHaveBeenCalledWith({
      ...subscription(endpointOne),
      lastSentFingerprint: 'changed',
      lastSentAt: 100_000,
    });
  });

  it.each([
    {
      name: 'the same fingerprint as the last push',
      lastSentAt: null,
    },
    {
      name: 'the same fingerprint after a server restart with an old send time',
      lastSentAt: 0,
    },
  ])('does not send again for $name', async ({ lastSentAt }) => {
    const record = {
      ...subscription(endpointOne),
      lastSentFingerprint: 'unchanged',
      lastSentAt,
    };
    const { store } = storeFor([record]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprint: 'unchanged',
      send,
      now: () => 100_000 + CONSOLE_WEB_PUSH_MIN_INTERVAL_MS * 10,
    });

    expect(send).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('sends once for a subscription saved by the previous version, which has no fingerprint', async () => {
    const record = {
      ...subscription(endpointOne),
      lastSentFingerprint: null,
    };
    const { store } = storeFor([record]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprint: 'current',
      send,
      now: () => 100_000,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.anything(), 'current');
  });

  it('holds a change made inside the interval and sends it once the interval elapses', async () => {
    const { store } = storeFor([
      {
        ...subscription(endpointOne),
        lastSentFingerprint: 'first',
        lastSentAt: 100_000,
      },
    ]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprint: 'second',
      send,
      now: () => 100_000 + CONSOLE_WEB_PUSH_MIN_INTERVAL_MS - 1,
    });
    expect(send).not.toHaveBeenCalled();

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprint: 'second',
      send,
      now: () => 100_000 + CONSOLE_WEB_PUSH_MIN_INTERVAL_MS,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.anything(), 'second');
  });

  it.each([404, 410])(
    'deletes a subscription rejected with %i',
    async (statusCode) => {
      const { store, current } = storeFor([subscription(endpointOne)]);
      const error = Object.assign(new Error('push rejected'), { statusCode });

      await notifyConsoleWebPushSubscriptions({
        store,
        currentFingerprint: 'changed',
        send: jest.fn(async () => {
          throw error;
        }),
        now: () => 100_000,
      });

      expect(current).toHaveLength(0);
      expect(store.delete).toHaveBeenCalledWith(endpointOne);
    },
  );

  it('keeps other failures unsent, records the attempt, continues, and rejects with an aggregate error', async () => {
    const { store, current } = storeFor([
      subscription(endpointOne),
      subscription('https://fcm.googleapis.com/fcm/send/two'),
    ]);
    const send = jest
      .fn()
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce(undefined);

    await expect(
      notifyConsoleWebPushSubscriptions({
        store,
        currentFingerprint: 'changed',
        send,
        now: () => 100_000,
      }),
    ).rejects.toBeInstanceOf(AggregateError);

    expect(send).toHaveBeenCalledTimes(2);
    expect(current).toHaveLength(2);
    expect(store.save).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: endpointOne,
        lastSentFingerprint: 'previously-sent',
        lastSentAt: 100_000,
      }),
    );
  });
});
