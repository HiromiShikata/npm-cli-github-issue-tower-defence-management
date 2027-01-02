import type { ClientDiagnosticListHydrationPhase } from '../logic/clientDiagnosticsContract';
import {
  notifyConsoleDetailWrites,
  updateConsoleItemDetailMemoryFromStoredDetail,
} from './consoleItemDetailMemory';
import type { ConsoleStoredLists } from './consoleListSync';
import {
  type ConsoleStoredDetail,
  notifyStoredConsoleDetailDeletes,
  notifyStoredConsoleDetailWrites,
  readStoredConsoleDetail as readStoredConsoleDetailRecord,
} from './consoleStoredDetailLookup';
import { openConsoleSyncDatabase } from './consoleSyncDatabase';

export type { ConsoleStoredDetail } from './consoleStoredDetailLookup';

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

export type ConsoleListHydrationPhaseReporter = (
  phase: ClientDiagnosticListHydrationPhase,
  storedRevisionPresent?: boolean,
  elapsedMs?: number,
) => void;

export const readStoredConsoleLists = async (
  pjcode: string,
  reportPhase: ConsoleListHydrationPhaseReporter = () => undefined,
  factory: IDBFactory = indexedDB,
): Promise<ConsoleStoredLists | null> => {
  reportPhase('open_started');
  let database: IDBDatabase;
  try {
    database = await openConsoleSyncDatabase(factory);
  } catch (cause: unknown) {
    reportPhase('error');
    throw cause;
  }
  reportPhase('open_succeeded');
  try {
    return await new Promise<ConsoleStoredLists | null>((resolve, reject) => {
      const transaction = database.transaction('projectLists', 'readonly');
      transaction.oncomplete = () => reportPhase('transaction_completed');
      transaction.onerror = () => {
        reportPhase('error');
        reject(transaction.error);
      };
      transaction.onabort = () => {
        reportPhase('error');
        reject(
          transaction.error ?? new Error('Console sync transaction aborted'),
        );
      };
      const request = transaction.objectStore('projectLists').get(pjcode);
      request.onsuccess = () => {
        const record =
          (request.result as ConsoleStoredLists | undefined) ?? null;
        reportPhase(
          record === null ? 'miss' : 'get_succeeded',
          record !== null,
        );
        resolve(record);
      };
    });
  } finally {
    database.close();
  }
};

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

export const listStoredConsoleProjectCodes = async (
  factory: IDBFactory = indexedDB,
): Promise<string[]> => {
  const database = await openConsoleSyncDatabase(factory);
  try {
    return await new Promise<string[]>((resolve, reject) => {
      const request = database
        .transaction('projectLists', 'readonly')
        .objectStore('projectLists')
        .getAllKeys();
      request.onsuccess = () =>
        resolve(
          request.result.filter(
            (key): key is string => typeof key === 'string',
          ),
        );
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
};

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
  readStoredConsoleDetailRecord(pjcode, projectItemId);

export const writeConsoleDetails = async (
  pjcode: string,
  details: Array<{ projectItemId: string; revision: number; detail: object }>,
): Promise<void> => {
  await runTransaction('projectDetails', 'readwrite', async (transaction) => {
    const store = transaction.objectStore('projectDetails');
    for (const entry of details) {
      store.put({ pjcode, ...entry });
    }
  });
  notifyStoredConsoleDetailWrites(
    details.map((entry) => ({ pjcode, ...entry })),
  );
  for (const entry of details) {
    const url = (entry.detail as { url?: unknown }).url;
    if (typeof url === 'string') {
      updateConsoleItemDetailMemoryFromStoredDetail(url, entry.detail);
    }
  }
  const projectItemIds = details.map((entry) => entry.projectItemId);
  notifyConsoleDetailWrites(pjcode, projectItemIds);
};

export const deleteConsoleDetails = (
  pjcode: string,
  projectItemIds: string[],
): Promise<void> =>
  runTransaction('projectDetails', 'readwrite', async (transaction) => {
    const store = transaction.objectStore('projectDetails');
    for (const projectItemId of projectItemIds) {
      store.delete([pjcode, projectItemId]);
    }
  }).then(() => {
    notifyStoredConsoleDetailDeletes(pjcode, projectItemIds);
  });

export const replaceAllConsoleDetails = (pjcode: string): Promise<void> =>
  runTransaction('projectDetails', 'readwrite', async (transaction) => {
    transaction
      .objectStore('projectDetails')
      .delete(IDBKeyRange.bound([pjcode], [pjcode, []]));
  }).then(() => {
    notifyStoredConsoleDetailDeletes(pjcode);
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
  ).then(() => {
    notifyStoredConsoleDetailDeletes();
  });
