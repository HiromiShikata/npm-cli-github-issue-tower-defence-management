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

const openDatabase = (factory: IDBFactory): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE_NAME, {
        autoIncrement: true,
      });
      store.createIndex(ID_INDEX_NAME, ID_KEY_PATH, { unique: true });
    };
    request.onsuccess = () => resolve(request.result);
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
      databasePromise = openDatabase(factory).catch(
        (cause: unknown): never => {
          databasePromise = null;
          throw cause;
        },
      );
    }
    return databasePromise;
  };

  return {
    putAction: async (action) => {
      const db = await database();
      const transaction = createReadwriteTransaction(db);
      await Promise.all([
        upsertInTransaction(transaction, action),
        transactionDone(transaction),
      ]);
    },
    listActions: async () => {
      const db = await database();
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const actions = (await requestToPromise(
        transaction.objectStore(STORE_NAME).getAll(),
      )) as ConsoleOfflineQueuedAction[];
      return actions;
    },
    removeAction: async (id) => {
      const db = await database();
      const transaction = createReadwriteTransaction(db);
      await Promise.all([
        removeInTransaction(transaction, id),
        transactionDone(transaction),
      ]);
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
