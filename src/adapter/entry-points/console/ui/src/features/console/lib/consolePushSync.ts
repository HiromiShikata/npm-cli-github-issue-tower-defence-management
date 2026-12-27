import {
  listStoredConsoleProjectCodes,
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from './consoleDeviceStore';
import { enqueueConsoleItemDetailPrefetch } from './consoleItemDetailPrefetch';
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
  const failures: unknown[] = [];
  try {
    for (const pjcode of await listStoredConsoleProjectCodes(input.indexedDb)) {
      try {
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
            if (response.ok === false)
              throw new Error(`HTTP ${response.status}`);
            const body = await response.json();
            if (body && typeof body === 'object' && body.tabs) {
              for (const [tabName, change] of Object.entries(body.tabs)) {
                if (!change || typeof change !== 'object') continue;
                const rows = (change as { upserts?: unknown[] }).upserts
                  ?.map((entry) =>
                    entry && typeof entry === 'object'
                      ? (entry as { row?: unknown }).row
                      : undefined,
                  )
                  .filter(
                    (row): row is Record<string, unknown> =>
                      row !== undefined &&
                      typeof row === 'object' &&
                      row !== null,
                  );
                if (rows !== undefined && rows.length > 0) {
                  enqueueConsoleItemDetailPrefetch(
                    { items: rows },
                    tabName as Parameters<
                      typeof enqueueConsoleItemDetailPrefetch
                    >[1],
                  );
                }
              }
            }
            return body;
          },
          signal: new AbortController().signal,
        });
      } catch (error) {
        failures.push(error);
      }
    }
  } catch (error) {
    failures.push(error);
  }
  await input.showNotification('TDPM console', {
    tag: CONSOLE_PUSH_NOTIFICATION_TAG,
    silent: true,
    body: 'Open the console to see the lists.',
  });
  if (failures.length > 0) {
    const firstFailure = failures[0];
    throw new AggregateError(
      failures,
      firstFailure instanceof Error
        ? firstFailure.message
        : 'Console push sync failed',
    );
  }
};
