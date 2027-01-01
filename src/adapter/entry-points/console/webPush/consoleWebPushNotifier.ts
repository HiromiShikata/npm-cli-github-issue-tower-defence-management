import type { ConsoleWebPushFingerprints } from './consoleWebPushFingerprint';
import type {
  ConsoleWebPushSubscription,
  ConsoleWebPushSubscriptionRecord,
  ConsoleWebPushSubscriptionStore,
} from './consoleWebPushSubscriptionStore';

export type ConsoleWebPushSend = (
  subscription: ConsoleWebPushSubscription,
  payload: string,
) => Promise<void>;

export const CONSOLE_WEB_PUSH_MIN_INTERVAL_MS = 60_000;
export const CONSOLE_WEB_PUSH_OTHER_TAB_INTERVAL_MS = 600_000;
export const CONSOLE_WEB_PUSH_POLL_INTERVAL_MS = 5_000;

const hasOwnerActedChange = (
  record: ConsoleWebPushSubscriptionRecord,
  current: ConsoleWebPushFingerprints,
): boolean => record.lastSentOwnerActedFingerprint !== current.ownerActed;

const hasOtherTabChange = (
  record: ConsoleWebPushSubscriptionRecord,
  current: ConsoleWebPushFingerprints,
): boolean => record.lastSentOtherFingerprint !== current.other;

export const notifyConsoleWebPushSubscriptions = async (input: {
  store: ConsoleWebPushSubscriptionStore;
  currentFingerprints: ConsoleWebPushFingerprints;
  send: ConsoleWebPushSend;
  now: () => number;
}): Promise<void> => {
  const failures: unknown[] = [];
  const now = input.now();
  for (const record of await input.store.list()) {
    const ownerActedChanged = hasOwnerActedChange(
      record,
      input.currentFingerprints,
    );
    if (
      !ownerActedChanged &&
      !hasOtherTabChange(record, input.currentFingerprints)
    )
      continue;
    const minIntervalMs = ownerActedChanged
      ? CONSOLE_WEB_PUSH_MIN_INTERVAL_MS
      : CONSOLE_WEB_PUSH_OTHER_TAB_INTERVAL_MS;
    if (record.lastSentAt !== null && now - record.lastSentAt < minIntervalMs)
      continue;
    try {
      await input.send(record, input.currentFingerprints.ownerActed);
      await input.store.save({
        ...record,
        lastSentOwnerActedFingerprint: input.currentFingerprints.ownerActed,
        lastSentOtherFingerprint: input.currentFingerprints.other,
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
