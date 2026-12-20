import { openConsoleSyncDatabase } from './consoleSyncDatabase';

export type ConsoleDetailPage = {
  revision: number;
  resetRequired?: boolean;
  details: Array<{
    projectItemId: string;
    revision: number;
    updatedAt?: string;
    detail: object;
  }>;
  nextCursor: string | null;
};
export const backfillConsoleDetails = async (input: {
  pjcode: string;
  sinceRevision: number;
  limit: number;
  loadSyncState: () => Promise<{ cursor: string | null }>;
  fetchPage: (request: {
    pjcode: string;
    sinceRevision: number;
    limit: number;
    cursor: string | null;
    signal?: AbortSignal;
  }) => Promise<ConsoleDetailPage>;
  saveDetails?: (details: ConsoleDetailPage['details']) => Promise<void>;
  saveSyncState: (state: {
    cursor: string | null;
    revision?: number;
  }) => Promise<void>;
  signal?: AbortSignal;
  pageCap?: number;
}): Promise<{ nextCursor: string | null }> => {
  const saveDetails =
    input.saveDetails ??
    (async (details: ConsoleDetailPage['details']): Promise<void> => {
      const database = await openConsoleSyncDatabase();
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = database.transaction('details', 'readwrite');
          const store = transaction.objectStore('details');
          for (const detail of details) {
            store.put({
              pjcode: input.pjcode,
              projectItemId: detail.projectItemId,
              revision: detail.revision,
              updatedAt: detail.updatedAt,
              detail: detail.detail,
            });
          }
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        });
      } finally {
        database.close();
      }
    });
  let cursor = (await input.loadSyncState()).cursor;
  for (let pageNumber = 0; pageNumber < (input.pageCap ?? 1000); pageNumber++) {
    if (input.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const previousCursor = cursor;
    const page = await input.fetchPage({
      pjcode: input.pjcode,
      sinceRevision: input.sinceRevision,
      limit: input.limit,
      cursor,
      signal: input.signal,
    });
    if (page.resetRequired) return { nextCursor: null };
    await saveDetails(page.details);
    cursor = page.nextCursor;
    await input.saveSyncState({ cursor, revision: page.revision });
    if (cursor === null || cursor === previousCursor)
      return { nextCursor: cursor };
  }
  return { nextCursor: cursor };
};
