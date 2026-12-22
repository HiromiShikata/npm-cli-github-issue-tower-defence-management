import type { ConsoleStoredLists } from './consoleListSync';
import { openConsoleSyncDatabase } from './consoleSyncDatabase';

export type ConsoleStoredDetail = {
  pjcode: string;
  projectItemId: string;
  revision: number;
  detail: object;
};

const runTransaction = async <T>(
  storeNames: string | string[],
  mode: IDBTransactionMode,
  run: (transaction: IDBTransaction) => Promise<T>,
): Promise<T> => {
  const database = await openConsoleSyncDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeNames, mode);
      let value: T | undefined;
      transaction.oncomplete = () => resolve(value as T);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(
          transaction.error ?? new Error('Console sync transaction aborted'),
        );
      run(transaction).then(
        (result) => {
          value = result;
        },
        (error: unknown) => {
          transaction.abort();
          reject(error);
        },
      );
    });
  } finally {
    database.close();
  }
};

const requestToPromise = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export const readStoredConsoleLists = (
  pjcode: string,
): Promise<ConsoleStoredLists | null> =>
  runTransaction('projectLists', 'readonly', async (transaction) => {
    const record = await requestToPromise(
      transaction.objectStore('projectLists').get(pjcode),
    );
    return (record as ConsoleStoredLists | undefined) ?? null;
  });

export const writeStoredConsoleLists = (
  stored: ConsoleStoredLists,
): Promise<void> =>
  runTransaction('projectLists', 'readwrite', async (transaction) => {
    const store = transaction.objectStore('projectLists');
    const existing = await requestToPromise(store.get(stored.pjcode));
    if (
      existing !== undefined &&
      typeof existing === 'object' &&
      existing !== null &&
      'revision' in existing &&
      existing.revision === stored.revision
    ) {
      return;
    }
    store.put(stored);
  });

export const readConsoleDetailRevision = (
  pjcode: string,
): Promise<number | null> =>
  runTransaction('projectDetailSyncState', 'readonly', async (transaction) => {
    const record = await requestToPromise(
      transaction.objectStore('projectDetailSyncState').get(pjcode),
    );
    const revision = (record as { revision?: unknown } | undefined)?.revision;
    return typeof revision === 'number' ? revision : null;
  });

export const writeConsoleDetailRevision = (
  pjcode: string,
  revision: number,
): Promise<void> =>
  runTransaction('projectDetailSyncState', 'readwrite', async (transaction) => {
    transaction.objectStore('projectDetailSyncState').put({ pjcode, revision });
  });

export const readStoredConsoleDetail = (
  pjcode: string,
  projectItemId: string,
): Promise<ConsoleStoredDetail | null> =>
  runTransaction('projectDetails', 'readonly', async (transaction) => {
    const record = await requestToPromise(
      transaction.objectStore('projectDetails').get([pjcode, projectItemId]),
    );
    return (record as ConsoleStoredDetail | undefined) ?? null;
  });

export const writeConsoleDetails = (
  pjcode: string,
  details: Array<{ projectItemId: string; revision: number; detail: object }>,
): Promise<void> =>
  runTransaction('projectDetails', 'readwrite', async (transaction) => {
    const store = transaction.objectStore('projectDetails');
    for (const entry of details) {
      store.put({ pjcode, ...entry });
    }
  });

export const deleteConsoleDetails = (
  pjcode: string,
  projectItemIds: string[],
): Promise<void> =>
  runTransaction('projectDetails', 'readwrite', async (transaction) => {
    const store = transaction.objectStore('projectDetails');
    for (const projectItemId of projectItemIds) {
      store.delete([pjcode, projectItemId]);
    }
  });

export const replaceAllConsoleDetails = (pjcode: string): Promise<void> =>
  runTransaction('projectDetails', 'readwrite', async (transaction) => {
    transaction
      .objectStore('projectDetails')
      .delete(IDBKeyRange.bound([pjcode], [pjcode, []]));
  });

/** Empties every device copy. Used to isolate tests from one another. */
export const clearConsoleDeviceStore = (): Promise<void> =>
  runTransaction(
    ['projectLists', 'projectDetails', 'projectDetailSyncState'],
    'readwrite',
    async (transaction) => {
      transaction.objectStore('projectLists').clear();
      transaction.objectStore('projectDetails').clear();
      transaction.objectStore('projectDetailSyncState').clear();
    },
  );
