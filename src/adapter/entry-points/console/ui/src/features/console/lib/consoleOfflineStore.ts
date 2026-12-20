import type {
  ConsoleSyncDetail,
  ConsoleSyncPayload,
} from '../logic/consoleSyncPayload';

export type StoredTabList = { syncedAt: string; list: unknown };
export type StoredItemDetail = ConsoleSyncDetail & { syncedAt: string };
type StoredListRow = {
  pjcode: string;
  tab: string;
  syncedAt: string;
  list: unknown;
};
type StoredMetaRow = {
  pjcode: string;
  syncedAt: string;
  itemCount: number;
  commentsCompleteCount: number;
  revision: number;
  syncTag: string | null;
};
type StoredDetailRow = StoredItemDetail & { pjcode: string };

export type ConsoleOfflineStore = ReturnType<typeof createConsoleOfflineStore>;
export const CONSOLE_OFFLINE_SYNC_EVENT = 'console-offline-sync-complete';
type ConsoleOfflineSyncInput = Omit<ConsoleSyncPayload, 'details'> & {
  details: readonly (ConsoleSyncDetail | Record<string, unknown>)[];
};

const requestResult = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB request failed'));
  });

export const createConsoleOfflineStore = (indexedDb: IDBFactory) => {
  const subscribers = new Set<() => void>();
  const database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDb.open('tdpm-console-offline', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('lists'))
        db.createObjectStore('lists', { keyPath: ['pjcode', 'tab'] });
      if (!db.objectStoreNames.contains('details')) {
        const details = db.createObjectStore('details', {
          keyPath: ['pjcode', 'projectItemId'],
        });
        details.createIndex('byUrl', 'url', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta'))
        db.createObjectStore('meta', { keyPath: 'pjcode' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB open failed'));
  });
  return {
    replaceSync: async (payload: ConsoleOfflineSyncInput): Promise<void> => {
      const tx = (await database).transaction(
        ['lists', 'details', 'meta'],
        'readwrite',
      );
      const lists = tx.objectStore('lists');
      const details = tx.objectStore('details');
      const meta = tx.objectStore('meta');
      const oldLists = (await requestResult(lists.getAll())) as StoredListRow[];
      const oldDetails = (await requestResult(
        details.getAll(),
      )) as StoredDetailRow[];
      const oldMeta = (await requestResult(meta.get(payload.pjcode))) as
        StoredMetaRow | undefined;
      const oldDetailsById = new Map(
        oldDetails
          .filter((row) => row.pjcode === payload.pjcode)
          .map((row) => [row.projectItemId, row]),
      );
      for (const row of oldLists)
        if (row.pjcode === payload.pjcode)
          await requestResult(lists.delete([row.pjcode, row.tab]));
      for (const row of oldDetails) {
        if (row.pjcode !== payload.pjcode) continue;
        if (!payload.detailProjectItemIds.includes(row.projectItemId))
          await requestResult(details.delete([row.pjcode, row.projectItemId]));
      }
      if (oldMeta !== undefined)
        await requestResult(meta.delete(payload.pjcode));
      for (const [tab, list] of Object.entries(payload.lists))
        await requestResult(
          lists.put({
            pjcode: payload.pjcode,
            tab,
            syncedAt: payload.syncedAt,
            list,
          } satisfies StoredListRow),
        );
      for (const detail of payload.details) {
        if (
          typeof detail.projectItemId !== 'string' ||
          typeof detail.url !== 'string'
        )
          continue;
        const oldDetail = oldDetailsById.get(detail.projectItemId);
        const keepsStoredComments =
          oldDetail?.commentsComplete === true &&
          detail.commentsComplete === false;
        await requestResult(
          details.put({
            ...detail,
            ...(keepsStoredComments
              ? {
                  commentCount: oldDetail.commentCount,
                  lastCommentId: oldDetail.lastCommentId,
                  lastCommentUpdatedAt: oldDetail.lastCommentUpdatedAt,
                  comments: oldDetail.comments,
                  commentsComplete: true,
                }
              : {}),
            ...(detail.pullRequests === undefined &&
            oldDetail?.pullRequests !== undefined
              ? { pullRequests: oldDetail.pullRequests }
              : {}),
            pjcode: payload.pjcode,
            syncedAt: payload.syncedAt,
          } as StoredDetailRow),
        );
      }
      await requestResult(
        meta.put({
          pjcode: payload.pjcode,
          syncedAt: payload.syncedAt,
          ...payload.completeness,
          revision: payload.revision,
          syncTag: payload.syncTag ?? null,
        } satisfies StoredMetaRow),
      );
      if (typeof window !== 'undefined')
        window.dispatchEvent(
          new CustomEvent(CONSOLE_OFFLINE_SYNC_EVENT, {
            detail: { pjcode: payload.pjcode },
          }),
        );
      subscribers.forEach((subscriber) => {
        subscriber();
      });
    },
    readTabList: async (
      pjcode: string,
      tab: string,
    ): Promise<StoredTabList | null> => {
      const row = (await requestResult(
        (await database)
          .transaction('lists', 'readonly')
          .objectStore('lists')
          .get([pjcode, tab]),
      )) as StoredListRow | undefined;
      return row === undefined
        ? null
        : { syncedAt: row.syncedAt, list: row.list };
    },
    readItemDetail: async (
      pjcode: string,
      projectItemId: string,
    ): Promise<StoredItemDetail | null> => {
      const row = (await requestResult(
        (await database)
          .transaction('details', 'readonly')
          .objectStore('details')
          .get([pjcode, projectItemId]),
      )) as StoredDetailRow | undefined;
      return row ?? null;
    },
    readItemDetailByUrl: async (
      pjcode: string,
      url: string,
    ): Promise<StoredItemDetail | null> => {
      const row = (await requestResult(
        (await database)
          .transaction('details', 'readonly')
          .objectStore('details')
          .index('byUrl')
          .get(url),
      )) as StoredDetailRow | undefined;
      return row?.pjcode === pjcode ? row : null;
    },
    readSyncMeta: async (pjcode: string) => {
      const row = (await requestResult(
        (await database)
          .transaction('meta', 'readonly')
          .objectStore('meta')
          .get(pjcode),
      )) as StoredMetaRow | undefined;
      return row === undefined
        ? null
        : {
            syncedAt: row.syncedAt,
            itemCount: row.itemCount,
            commentsCompleteCount: row.commentsCompleteCount,
            revision: row.revision,
            syncTag: row.syncTag ?? undefined,
          };
    },
    subscribe: (subscriber: () => void): (() => void) => {
      subscribers.add(subscriber);
      return () => subscribers.delete(subscriber);
    },
  };
};
