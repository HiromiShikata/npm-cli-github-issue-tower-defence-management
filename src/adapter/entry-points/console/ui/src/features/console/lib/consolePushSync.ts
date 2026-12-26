import {
  listStoredConsoleProjectCodes,
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from './consoleDeviceStore';
import { syncConsoleProjectLists } from './consoleListSync';

export const CONSOLE_PUSH_NOTIFICATION_TAG = 'tdpm-console-sync';

export const handleConsolePush = async (input: {
  indexedDb: IDBFactory;
  fetch: typeof fetch;
  showNotification: (
    title: string,
    options: NotificationOptions,
  ) => Promise<void>;
}): Promise<void> => {
  let failure: unknown;
  try {
    for (const pjcode of await listStoredConsoleProjectCodes(input.indexedDb)) {
      const stored = await readStoredConsoleLists(
        pjcode,
        undefined,
        input.indexedDb,
      );
      await syncConsoleProjectLists({
        pjcode,
        knownStored: stored,
        writeStored: (value) => writeStoredConsoleLists(value),
        fetchLists: async (projectCode, since, signal) => {
          const response = await input.fetch(
            `/projects/${projectCode}/lists?since=${since ?? ''}`,
            { credentials: 'same-origin', signal },
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        },
        signal: new AbortController().signal,
      });
    }
  } catch (error) {
    failure = error;
  }
  await input.showNotification('TDPM console', {
    tag: CONSOLE_PUSH_NOTIFICATION_TAG,
    silent: true,
    body: 'Console lists were updated.',
  });
  if (failure !== undefined) throw failure;
};
