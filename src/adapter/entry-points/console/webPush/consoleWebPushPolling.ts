import {
  CONSOLE_WEB_PUSH_POLL_INTERVAL_MS,
  notifyConsoleWebPushSubscriptions,
} from './consoleWebPushNotifier';
import { createConsoleWebPushSend } from './consoleWebPushSend';
import type { ConsoleWebPushOptions } from './consoleWebPushOptions';
import type { ConsoleWebPushSubscriptionStore } from './consoleWebPushSubscriptionStore';
import { readConsoleWebPushCurrentRevision } from './consoleWebPushRevision';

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
    void (async () => {
      const records = await input.store.list();
      if (running || records.length === 0) return;
      running = true;
      try {
        send ??= createConsoleWebPushSend(input.options);
        let currentRevision: number;
        try {
          currentRevision = readConsoleWebPushCurrentRevision({
            reader: { readLists: input.readLists },
            dataDirectory: input.dataDirectory,
            projectCodes: input.projectCodes,
          });
        } catch (error) {
          input.onError(error);
          currentRevision = Math.max(
            ...records.map((record) => record.lastSentRevision + 1),
          );
        }
        await notifyConsoleWebPushSubscriptions({
          store: input.store,
          currentRevision,
          send,
          now: input.now,
        });
      } catch (error) {
        input.onError(error);
      } finally {
        running = false;
      }
    })().catch(input.onError);
  }, CONSOLE_WEB_PUSH_POLL_INTERVAL_MS);
  timer.unref();
  return timer;
};
