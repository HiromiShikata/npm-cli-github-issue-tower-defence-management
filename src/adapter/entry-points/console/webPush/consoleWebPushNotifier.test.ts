import {
  CONSOLE_WEB_PUSH_MIN_INTERVAL_MS,
  CONSOLE_WEB_PUSH_OTHER_TAB_INTERVAL_MS,
  notifyConsoleWebPushSubscriptions,
} from './consoleWebPushNotifier';
import type { ConsoleWebPushFingerprints } from './consoleWebPushFingerprint';
import type {
  ConsoleWebPushSubscriptionRecord,
  ConsoleWebPushSubscriptionStore,
} from './consoleWebPushSubscriptionStore';

const endpointOne = 'https://fcm.googleapis.com/fcm/send/one';

const sentState: ConsoleWebPushFingerprints = {
  ownerActed: 'owner-1',
  other: 'other-1',
};

const subscription = (
  overrides: Partial<ConsoleWebPushSubscriptionRecord> = {},
): ConsoleWebPushSubscriptionRecord => ({
  endpoint: endpointOne,
  keys: { p256dh: 'p256dh', auth: 'auth' },
  lastSentOwnerActedFingerprint: sentState.ownerActed,
  lastSentOtherFingerprint: sentState.other,
  lastSentAt: null,
  ...overrides,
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
  it('sends the owner-acted fingerprint when owner-acted content changed and records both fingerprints', async () => {
    const { store } = storeFor([subscription()]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprints: { ownerActed: 'owner-2', other: 'other-1' },
      send,
      now: () => 100_000,
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: endpointOne }),
      'owner-2',
    );
    expect(store.save).toHaveBeenCalledWith(
      subscription({
        lastSentOwnerActedFingerprint: 'owner-2',
        lastSentOtherFingerprint: 'other-1',
        lastSentAt: 100_000,
      }),
    );
  });

  it.each([
    { name: 'never sent before', lastSentAt: null },
    {
      name: 'sent long ago, so a restart does not hide the change',
      lastSentAt: 0,
    },
  ])(
    'does not send unchanged content again when $name',
    async ({ lastSentAt }) => {
      const { store } = storeFor([subscription({ lastSentAt })]);
      const send = jest.fn(async () => undefined);

      await notifyConsoleWebPushSubscriptions({
        store,
        currentFingerprints: sentState,
        send,
        now: () => 100_000 + CONSOLE_WEB_PUSH_OTHER_TAB_INTERVAL_MS * 10,
      });

      expect(send).not.toHaveBeenCalled();
      expect(store.save).not.toHaveBeenCalled();
    },
  );

  it('holds an owner-acted change inside the 60 second interval and sends it after', async () => {
    const { store } = storeFor([subscription({ lastSentAt: 100_000 })]);
    const send = jest.fn(async () => undefined);
    const changed = { ownerActed: 'owner-2', other: 'other-1' };

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprints: changed,
      send,
      now: () => 100_000 + CONSOLE_WEB_PUSH_MIN_INTERVAL_MS - 1,
    });
    expect(send).not.toHaveBeenCalled();

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprints: changed,
      send,
      now: () => 100_000 + CONSOLE_WEB_PUSH_MIN_INTERVAL_MS,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.anything(), 'owner-2');
  });

  it('does not push an other-tab-only change inside 10 minutes of the last push', async () => {
    const { store } = storeFor([subscription({ lastSentAt: 100_000 })]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprints: { ownerActed: 'owner-1', other: 'other-2' },
      send,
      now: () => 100_000 + CONSOLE_WEB_PUSH_OTHER_TAB_INTERVAL_MS - 1,
    });

    expect(send).not.toHaveBeenCalled();
  });

  it('pushes an other-tab-only change once 10 minutes have passed since the last push', async () => {
    const { store } = storeFor([subscription({ lastSentAt: 100_000 })]);
    const send = jest.fn(async () => undefined);
    const otherChanged = { ownerActed: 'owner-1', other: 'other-2' };

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprints: otherChanged,
      send,
      now: () => 100_000 + CONSOLE_WEB_PUSH_OTHER_TAB_INTERVAL_MS,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(store.save).toHaveBeenCalledWith(
      subscription({
        lastSentOtherFingerprint: 'other-2',
        lastSentAt: 100_000 + CONSOLE_WEB_PUSH_OTHER_TAB_INTERVAL_MS,
      }),
    );
  });

  it('pushes an other-tab-only change at once when nothing was pushed before', async () => {
    const { store } = storeFor([subscription()]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprints: { ownerActed: 'owner-1', other: 'other-2' },
      send,
      now: () => 100_000,
    });

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('pushes once for a subscription saved by the released version, which has no fingerprints', async () => {
    const { store } = storeFor([
      subscription({
        lastSentOwnerActedFingerprint: null,
        lastSentOtherFingerprint: null,
      }),
    ]);
    const send = jest.fn(async () => undefined);

    await notifyConsoleWebPushSubscriptions({
      store,
      currentFingerprints: sentState,
      send,
      now: () => 100_000,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.anything(), 'owner-1');
  });

  it.each([404, 410])(
    'deletes a subscription rejected with %i',
    async (statusCode) => {
      const { store, current } = storeFor([subscription()]);
      const error = Object.assign(new Error('push rejected'), { statusCode });

      await notifyConsoleWebPushSubscriptions({
        store,
        currentFingerprints: { ownerActed: 'owner-2', other: 'other-1' },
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
      subscription(),
      subscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/two' }),
    ]);
    const send = jest
      .fn()
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce(undefined);

    await expect(
      notifyConsoleWebPushSubscriptions({
        store,
        currentFingerprints: { ownerActed: 'owner-2', other: 'other-1' },
        send,
        now: () => 100_000,
      }),
    ).rejects.toBeInstanceOf(AggregateError);

    expect(send).toHaveBeenCalledTimes(2);
    expect(current).toHaveLength(2);
    expect(store.save).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: endpointOne,
        lastSentOwnerActedFingerprint: 'owner-1',
        lastSentOtherFingerprint: 'other-1',
        lastSentAt: 100_000,
      }),
    );
  });
});
