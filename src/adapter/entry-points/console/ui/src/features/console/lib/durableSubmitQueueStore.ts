import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';

const DATABASE_NAME = 'console-submit-queue';
const DATABASE_VERSION = 2;
const STORE_NAME = 'submits';
const AUDIT_STORE_NAME = 'submitRemovalAudits';
const ID_INDEX_NAME = 'byId';
const ID_KEY_PATH = 'id';

const LEGACY_DELIVERY_QUEUE_STORAGE_KEY = 'console-action-delivery-queue';
const LEGACY_OFFLINE_QUEUE_STORAGE_KEY = 'console-offline-action-queue';
const LEGACY_SUBMIT_STORAGE_KEYS: ReadonlyArray<string> = [
  LEGACY_DELIVERY_QUEUE_STORAGE_KEY,
  LEGACY_OFFLINE_QUEUE_STORAGE_KEY,
];

/**
 * A record of one removal from the durable send queue. It is written in the
 * same IndexedDB transaction as the delete and stays on the device until the
 * server acknowledges it.
 */
export type SubmitRemovalAuditRecord = {
  id: string;
  type: 'submit_removal_audit';
  actionId: string;
  reason: string;
  at: string;
  pageLoadId: string;
  bundleVersion: string;
};

export type DurableSubmitQueueStore = {
  putAction(action: ConsoleOfflineQueuedAction): Promise<void>;
  listActions(): Promise<ConsoleOfflineQueuedAction[]>;
  removeAction(id: string, audit: SubmitRemovalAuditRecord): Promise<void>;
  listSubmitRemovalAudits(): Promise<SubmitRemovalAuditRecord[]>;
  deleteSubmitRemovalAudits(ids: ReadonlyArray<string>): Promise<void>;
  databaseWasCreated?: () => boolean;
};

const requestToPromise = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const transactionDone = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(
        transaction.error ??
          new Error('The IndexedDB transaction for a submit was aborted.'),
      );
  });

const openDatabase = (
  factory: IDBFactory,
  onClose: (database: IDBDatabase) => void,
  onCreated: () => void,
): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) onCreated();
      const upgradingDatabase = request.result;
      if (!upgradingDatabase.objectStoreNames.contains(STORE_NAME)) {
        const store = upgradingDatabase.createObjectStore(STORE_NAME, {
          autoIncrement: true,
        });
        store.createIndex(ID_INDEX_NAME, ID_KEY_PATH, { unique: true });
      }
      if (!upgradingDatabase.objectStoreNames.contains(AUDIT_STORE_NAME)) {
        upgradingDatabase.createObjectStore(AUDIT_STORE_NAME, {
          keyPath: 'id',
        });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onclose = () => onClose(database);
      database.onversionchange = () => {
        database.close();
        onClose(database);
      };
      resolve(database);
    };
    request.onerror = () => reject(request.error);
  });

const createReadwriteTransaction = (
  db: IDBDatabase,
  scope: ReadonlyArray<string>,
): IDBTransaction => {
  try {
    return db.transaction(scope as string[], 'readwrite', {
      durability: 'strict',
    });
  } catch (cause: unknown) {
    if (!(cause instanceof TypeError)) throw cause;
    return db.transaction(scope as string[], 'readwrite');
  }
};

const isInvalidStateError = (cause: unknown): boolean =>
  cause instanceof DOMException && cause.name === 'InvalidStateError';

const upsertInTransaction = async (
  transaction: IDBTransaction,
  action: ConsoleOfflineQueuedAction,
): Promise<void> => {
  const store = transaction.objectStore(STORE_NAME);
  const existingKey = await requestToPromise(
    store.index(ID_INDEX_NAME).getKey(action.id),
  );
  if (existingKey === undefined) {
    store.add(action);
    return;
  }
  store.put(action, existingKey);
};

const removeInTransaction = async (
  transaction: IDBTransaction,
  id: string,
  audit: SubmitRemovalAuditRecord,
): Promise<void> => {
  const store = transaction.objectStore(STORE_NAME);
  const existingKey = await requestToPromise(
    store.index(ID_INDEX_NAME).getKey(id),
  );
  if (existingKey !== undefined) {
    store.delete(existingKey);
  }
  transaction.objectStore(AUDIT_STORE_NAME).put(audit);
};

export const createDurableSubmitQueueStore = (
  getFactory: () => IDBFactory | null,
): DurableSubmitQueueStore => {
  let databasePromise: Promise<IDBDatabase> | null = null;
  let databaseConnection: IDBDatabase | null = null;
  let created = false;
  const dropDatabase = (database: IDBDatabase): void => {
    if (databaseConnection === database) {
      databaseConnection = null;
      databasePromise = null;
    }
    database.close();
  };
  const database = (): Promise<IDBDatabase> => {
    const factory = getFactory();
    if (factory === null) {
      return Promise.reject(
        new Error(
          'This browser does not provide IndexedDB, so submits cannot be saved.',
        ),
      );
    }
    if (databasePromise === null) {
      let opening: Promise<IDBDatabase>;
      opening = openDatabase(
        factory,
        (closedDatabase) => {
          if (
            databaseConnection === closedDatabase ||
            databasePromise === opening
          ) {
            databasePromise = null;
          }
          dropDatabase(closedDatabase);
        },
        () => {
          created = true;
        },
      ).then((openedDatabase) => {
        databaseConnection = openedDatabase;
        return openedDatabase;
      });
      databasePromise = opening.catch((cause: unknown): never => {
        databasePromise = null;
        throw cause;
      });
    }
    return databasePromise;
  };
  const runTransaction = async <T>(
    mode: IDBTransactionMode,
    scope: ReadonlyArray<string>,
    operation: (transaction: IDBTransaction) => Promise<T>,
  ): Promise<T> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const db = await database();
      let transaction: IDBTransaction;
      try {
        transaction =
          mode === 'readwrite'
            ? createReadwriteTransaction(db, scope)
            : db.transaction(scope as string[], mode);
      } catch (cause: unknown) {
        if (!isInvalidStateError(cause) || attempt === 1) throw cause;
        dropDatabase(db);
        continue;
      }
      return operation(transaction);
    }
    throw new Error('Failed to create an IndexedDB transaction.');
  };

  return {
    putAction: async (action) => {
      await runTransaction('readwrite', [STORE_NAME], (transaction) =>
        Promise.all([
          upsertInTransaction(transaction, action),
          transactionDone(transaction),
        ]).then(() => undefined),
      );
    },
    listActions: async () => {
      return runTransaction(
        'readonly',
        [STORE_NAME],
        async (transaction) =>
          (await requestToPromise(
            transaction.objectStore(STORE_NAME).getAll(),
          )) as ConsoleOfflineQueuedAction[],
      );
    },
    databaseWasCreated: () => created,
    removeAction: async (id, audit) => {
      await runTransaction(
        'readwrite',
        [STORE_NAME, AUDIT_STORE_NAME],
        (transaction) =>
          Promise.all([
            removeInTransaction(transaction, id, audit),
            transactionDone(transaction),
          ]).then(() => undefined),
      );
    },
    listSubmitRemovalAudits: async () =>
      runTransaction(
        'readonly',
        [AUDIT_STORE_NAME],
        async (transaction) =>
          (await requestToPromise(
            transaction.objectStore(AUDIT_STORE_NAME).getAll(),
          )) as SubmitRemovalAuditRecord[],
      ),
    deleteSubmitRemovalAudits: async (ids) => {
      if (ids.length === 0) return;
      await runTransaction('readwrite', [AUDIT_STORE_NAME], (transaction) => {
        const store = transaction.objectStore(AUDIT_STORE_NAME);
        for (const id of ids) store.delete(id);
        return transactionDone(transaction);
      });
    },
  };
};

const isLegacySubmitEntry = (
  value: unknown,
): value is ConsoleOfflineQueuedAction =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { id?: unknown }).id === 'string';

const parseLegacyEntries = (
  key: string,
  raw: string,
): ConsoleOfflineQueuedAction[] => {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every(isLegacySubmitEntry)) {
    throw new Error(
      `The legacy submit storage key ${key} does not hold a list of submits.`,
    );
  }
  return parsed;
};

export const migrateLegacySubmitStorage = async (
  store: DurableSubmitQueueStore,
  storage: Pick<Storage, 'getItem' | 'removeItem'>,
): Promise<number> => {
  const knownIds = new Set(
    (await store.listActions()).map((action) => action.id),
  );
  let migratedCount = 0;
  for (const key of LEGACY_SUBMIT_STORAGE_KEYS) {
    const raw = storage.getItem(key);
    if (raw === null) continue;
    for (const entry of parseLegacyEntries(key, raw)) {
      if (knownIds.has(entry.id)) continue;
      await store.putAction(entry);
      knownIds.add(entry.id);
      migratedCount += 1;
    }
    storage.removeItem(key);
  }
  return migratedCount;
};

export const durableSubmitQueueStore = createDurableSubmitQueueStore(() =>
  typeof indexedDB === 'undefined' ? null : indexedDB,
);
