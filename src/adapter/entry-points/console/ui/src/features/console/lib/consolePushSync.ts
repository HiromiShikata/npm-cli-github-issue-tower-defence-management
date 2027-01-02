import { isConsoleOwnerActedOnTab } from '../../../../../../../../domain/usecases/ConsoleAutomaticProjectNavigationDecideUseCase';
import { parseComments, storeLocalItemDetailCopies } from './consoleApi';
import {
  listStoredConsoleProjectCodes,
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from './consoleDeviceStore';
import { syncConsoleProjectLists } from './consoleListSync';

export const CONSOLE_PUSH_NOTIFICATION_TAG = 'tdpm-console-sync';
export const CONSOLE_PUSH_NOTIFICATION_BODY =
  'Open the console to see the lists.';

type ConsoleSyncNotificationRegistration = {
  getNotifications?: () => Promise<ReadonlyArray<{ close: () => void }>>;
};

// Closes every notification of this site, including the one Chrome shows by itself
// (its tag is user_visible_auto_notification), so none is left in the notification area.
export const closeConsoleSyncNotifications = async (
  registration: ConsoleSyncNotificationRegistration,
): Promise<void> => {
  if (registration.getNotifications === undefined) return;
  const notifications = await registration.getNotifications();
  for (const notification of notifications) {
    notification.close();
  }
};

export const closeConsoleSyncNotificationsWhenReady = (
  registration: Promise<ConsoleSyncNotificationRegistration>,
): Promise<void> => registration.then(closeConsoleSyncNotifications);

const MAX_ITEM_DETAIL_REQUESTS = 4;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const rowContentKey = (row: unknown): string =>
  JSON.stringify(
    isRecord(row)
      ? Object.fromEntries(
          Object.entries(row)
            .filter(([key]) => key !== 'createdAt')
            .sort(([left], [right]) => left.localeCompare(right)),
        )
      : row,
  );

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
              for (const [tabName, change] of Object.entries(body.tabs)) {
                if (!isConsoleOwnerActedOnTab(tabName)) continue;
                if (!change || typeof change !== 'object') continue;
                const upserts =
                  (change as { upserts?: unknown[] }).upserts ?? [];
                for (const entry of upserts) {
                  if (!isRecord(entry) || !isRecord(entry.row)) continue;
                  if (typeof entry.row.url !== 'string') continue;
                  const storedRow =
                    stored?.tabs[tabName]?.rows[String(entry.id)];
                  if (
                    storedRow !== undefined &&
                    rowContentKey(storedRow) === rowContentKey(entry.row)
                  )
                    continue;
                  updatedItemUrls.add(entry.row.url);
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
    body: CONSOLE_PUSH_NOTIFICATION_BODY,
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
    } catch (error) {
      console.warn(
        'Console push notification could not focus the open console window:',
        error,
      );
    }
  }
  await input.openWindow(input.scope);
};
