import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';

const DATABASE_NAME = 'console-submit-queue';
const DATABASE_VERSION = 1;
const STORE_NAME = 'submits';
const ID_INDEX_NAME = 'byId';
const ID_KEY_PATH = 'id';

const LEGACY_DELIVERY_QUEUE_STORAGE_KEY = 'console-action-delivery-queue';
const LEGACY_OFFLINE_QUEUE_STORAGE_KEY = 'console-offline-action-queue';
const LEGACY_SUBMIT_STORAGE_KEYS: ReadonlyArray<string> = [
  LEGACY_DELIVERY_QUEUE_STORAGE_KEY,
  LEGACY_OFFLINE_QUEUE_STORAGE_KEY,
];

export type DurableSubmitQueueStore = {
  putAction(action: ConsoleOfflineQueuedAction): Promise<void>;
  listActions(): Promise<ConsoleOfflineQueuedAction[]>;
  removeAction(id: string): Promise<void>;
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
    request.onupgradeneeded = () => {
      onCreated();
      const store = request.result.createObjectStore(STORE_NAME, {
        autoIncrement: true,
      });
      store.createIndex(ID_INDEX_NAME, ID_KEY_PATH, { unique: true });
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

const createReadwriteTransaction = (db: IDBDatabase): IDBTransaction => {
  try {
    return db.transaction(STORE_NAME, 'readwrite', { durability: 'strict' });
  } catch (cause: unknown) {
    if (!(cause instanceof TypeError)) throw cause;
    return db.transaction(STORE_NAME, 'readwrite');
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
): Promise<void> => {
  const store = transaction.objectStore(STORE_NAME);
  const existingKey = await requestToPromise(
    store.index(ID_INDEX_NAME).getKey(id),
  );
  if (existingKey !== undefined) {
    store.delete(existingKey);
  }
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
    operation: (transaction: IDBTransaction) => Promise<T>,
  ): Promise<T> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const db = await database();
      let transaction: IDBTransaction;
      try {
        transaction =
          mode === 'readwrite'
            ? createReadwriteTransaction(db)
            : db.transaction(STORE_NAME, mode);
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
      await runTransaction('readwrite', (transaction) =>
        Promise.all([
          upsertInTransaction(transaction, action),
          transactionDone(transaction),
        ]).then(() => undefined),
      );
    },
    listActions: async () => {
      return runTransaction(
        'readonly',
        async (transaction) =>
          (await requestToPromise(
            transaction.objectStore(STORE_NAME).getAll(),
          )) as ConsoleOfflineQueuedAction[],
      );
    },
    databaseWasCreated: () => created,
    removeAction: async (id) => {
      await runTransaction('readwrite', (transaction) =>
        Promise.all([
          removeInTransaction(transaction, id),
          transactionDone(transaction),
        ]).then(() => undefined),
      );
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
