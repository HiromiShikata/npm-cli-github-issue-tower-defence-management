import type {
  ConsoleWebPushSubscription,
  ConsoleWebPushSubscriptionStore,
} from './consoleWebPushSubscriptionStore';

export type ConsoleWebPushSend = (
  subscription: ConsoleWebPushSubscription,
  payload: string,
) => Promise<void>;

export const CONSOLE_WEB_PUSH_MIN_INTERVAL_MS = 60_000;
export const CONSOLE_WEB_PUSH_POLL_INTERVAL_MS = 5_000;

export const notifyConsoleWebPushSubscriptions = async (input: {
  store: ConsoleWebPushSubscriptionStore;
  currentFingerprint: string;
  send: ConsoleWebPushSend;
  now: () => number;
}): Promise<void> => {
  const failures: unknown[] = [];
  const now = input.now();
  for (const record of await input.store.list()) {
    if (record.lastSentFingerprint === input.currentFingerprint) continue;
    if (
      record.lastSentAt !== null &&
      now - record.lastSentAt < CONSOLE_WEB_PUSH_MIN_INTERVAL_MS
    )
      continue;
    try {
      await input.send(record, input.currentFingerprint);
      await input.store.save({
        ...record,
        lastSentFingerprint: input.currentFingerprint,
        lastSentAt: input.now(),
      });
    } catch (error) {
      const statusCode =
        error instanceof Error && 'statusCode' in error
          ? error.statusCode
          : undefined;
      if (statusCode === 404 || statusCode === 410)
        await input.store.delete(record.endpoint);
      else {
        await input.store.save({ ...record, lastSentAt: now });
        failures.push(error);
      }
    }
  }
  if (failures.length > 0) throw new AggregateError(failures);
};
