import { parseComments, storeLocalItemDetailCopies } from './consoleApi';
import {
  listStoredConsoleProjectCodes,
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from './consoleDeviceStore';
import { syncConsoleProjectLists } from './consoleListSync';

export const CONSOLE_PUSH_NOTIFICATION_TAG = 'tdpm-console-sync';

const MAX_ITEM_DETAIL_REQUESTS = 4;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const fetchUpdatedItemDetail = async (
  input: { fetch: typeof fetch },
  itemUrl: string,
): Promise<void> => {
  const encodedItemUrl = encodeURIComponent(itemUrl);
  const [bodyResponse, commentsResponse] = await Promise.all([
    input.fetch(`/api/itembody?url=${encodedItemUrl}`, {
      credentials: 'same-origin',
    }),
    input.fetch(`/api/comments?url=${encodedItemUrl}`, {
      credentials: 'same-origin',
    }),
  ]);
  if (bodyResponse.ok === false) {
    throw new Error(`HTTP ${bodyResponse.status} for item body ${itemUrl}`);
  }
  if (commentsResponse.ok === false) {
    throw new Error(
      `HTTP ${commentsResponse.status} for item comments ${itemUrl}`,
    );
  }
  const [bodyPayload, commentsPayload] = await Promise.all([
    bodyResponse.json(),
    commentsResponse.json(),
  ]);
  await storeLocalItemDetailCopies(
    itemUrl,
    isRecord(bodyPayload) && typeof bodyPayload.body === 'string'
      ? bodyPayload.body
      : '',
    parseComments(commentsPayload),
  );
};

const fetchUpdatedItemDetails = async (
  input: { fetch: typeof fetch },
  itemUrls: ReadonlyArray<string>,
): Promise<unknown[]> => {
  const failures: unknown[] = [];
  for (
    let offset = 0;
    offset < itemUrls.length;
    offset += MAX_ITEM_DETAIL_REQUESTS
  ) {
    const batch = itemUrls.slice(offset, offset + MAX_ITEM_DETAIL_REQUESTS);
    const results = await Promise.all(
      batch.map(async (itemUrl) => {
        try {
          await fetchUpdatedItemDetail(input, itemUrl);
          return null;
        } catch (error) {
          return error;
        }
      }),
    );
    for (const result of results) {
      if (result !== null) failures.push(result);
    }
  }
  return failures;
};

export const handleConsolePush = async (input: {
  indexedDb: IDBFactory;
  fetch: typeof fetch;
  showNotification: (
    title: string,
    options: NotificationOptions,
  ) => Promise<void>;
}): Promise<void> => {
  const failures: unknown[] = [];
  const updatedItemUrls = new Set<string>();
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
              for (const change of Object.values(body.tabs)) {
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
                for (const row of rows ?? []) {
                  if (typeof row.url === 'string') updatedItemUrls.add(row.url);
                }
              }
            }
            return body;
          },
          signal: new AbortController().signal,
        });
        failures.push(
          ...(await fetchUpdatedItemDetails(input, [...updatedItemUrls])),
        );
        updatedItemUrls.clear();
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

export type ConsoleNotificationClickWindowClient = {
  url: string;
  focus: () => Promise<unknown>;
};

// Tapping the console push notification focuses an open window of the same
// origin without navigating it, and otherwise opens the console root. The
// service worker scope is the console root, and a signed-in device reaches it
// through its cookie, so no access token is put in the URL.
export const handleConsoleNotificationClick = async (input: {
  notification: { close: () => void };
  scope: string;
  clients: {
    matchAll: (options: {
      type: 'window';
      includeUncontrolled: boolean;
    }) => Promise<ConsoleNotificationClickWindowClient[]>;
  };
  openWindow: (url: string) => Promise<unknown>;
}): Promise<void> => {
  input.notification.close();
  const consoleOrigin = new URL(input.scope).origin;
  const windows = await input.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  });
  const openWindowOfSameOrigin = windows.find(
    (windowClient) => new URL(windowClient.url).origin === consoleOrigin,
  );
  if (openWindowOfSameOrigin !== undefined) {
    try {
      await openWindowOfSameOrigin.focus();
      return;
    } catch {
      // A window that cannot be focused is replaced by opening the console.
    }
  }
  await input.openWindow(input.scope);
};
