import {
  CONSOLE_WEB_PUSH_POLL_INTERVAL_MS,
  notifyConsoleWebPushSubscriptions,
} from './consoleWebPushNotifier';
import { createConsoleWebPushSend } from './consoleWebPushSend';
import type { ConsoleWebPushOptions } from './consoleWebPushOptions';
import type { ConsoleWebPushSubscriptionStore } from './consoleWebPushSubscriptionStore';
import { readConsoleWebPushOwnerActedFingerprint } from './consoleWebPushFingerprint';

export const startConsoleWebPushPolling = (input: {
  options: ConsoleWebPushOptions;
  store: ConsoleWebPushSubscriptionStore;
  dataDirectory: string;
  projectCodes: readonly string[];
  readLists: (
    dataDirectory: string,
    projectCode: string,
    since: number | null,
  ) => { kind: string; body?: unknown };
  now: () => number;
  onError: (error: unknown) => void;
}): NodeJS.Timeout => {
  let send: ReturnType<typeof createConsoleWebPushSend> | null = null;
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void (async () => {
      try {
        const records = await input.store.list();
        if (records.length === 0) return;
        send ??= createConsoleWebPushSend(input.options);
        let currentFingerprint: string;
        try {
          currentFingerprint = readConsoleWebPushOwnerActedFingerprint({
            reader: { readLists: input.readLists },
            dataDirectory: input.dataDirectory,
            projectCodes: input.projectCodes,
          });
        } catch (error) {
          input.onError(error);
          return;
        }
        await notifyConsoleWebPushSubscriptions({
          store: input.store,
          currentFingerprint,
          send,
          now: input.now,
        });
      } catch (error) {
        input.onError(error);
      } finally {
        running = false;
      }
    })();
  }, CONSOLE_WEB_PUSH_POLL_INTERVAL_MS);
  timer.unref();
  return timer;
};
