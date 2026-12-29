import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';

const DATABASE_NAME = 'console-submit-queue';
const DATABASE_VERSION = 1;
const STORE_NAME = 'submits';
const AUDIT_DATABASE_NAME = 'console-submit-removal-audit';
const AUDIT_DATABASE_VERSION = 1;
const AUDIT_STORE_NAME = 'submitRemovalAudits';
const ID_INDEX_NAME = 'byId';
const ID_KEY_PATH = 'id';

const LEGACY_DELIVERY_QUEUE_STORAGE_KEY = 'console-action-delivery-queue';
const LEGACY_OFFLINE_QUEUE_STORAGE_KEY = 'console-offline-action-queue';
const LEGACY_SUBMIT_STORAGE_KEYS: ReadonlyArray<string> = [
  LEGACY_DELIVERY_QUEUE_STORAGE_KEY,
  LEGACY_OFFLINE_QUEUE_STORAGE_KEY,
];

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
  name: string,
  version: number,
  onClose: (database: IDBDatabase) => void,
  onCreated: () => void,
  createStore: (database: IDBDatabase) => void,
): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = factory.open(name, version);
    request.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) onCreated();
      createStore(request.result);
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
  databaseName = DATABASE_NAME,
): DurableSubmitQueueStore => {
  type DatabaseState = {
    promise: Promise<IDBDatabase> | null;
    connection: IDBDatabase | null;
  };
  const queueState: DatabaseState = { promise: null, connection: null };
  const auditState: DatabaseState = { promise: null, connection: null };
  let created = false;
  const dropDatabase = (state: DatabaseState, database: IDBDatabase): void => {
    if (state.connection === database) {
      state.connection = null;
      state.promise = null;
    }
    database.close();
  };
  const database = (
    state: DatabaseState,
    name: string,
    version: number,
    createStore: (database: IDBDatabase) => void,
    onCreated: () => void,
  ): Promise<IDBDatabase> => {
    const factory = getFactory();
    if (factory === null) {
      return Promise.reject(
        new Error(
          'This browser does not provide IndexedDB, so submits cannot be saved.',
        ),
      );
    }
    if (state.promise === null) {
      let opening: Promise<IDBDatabase>;
      opening = openDatabase(
        factory,
        name,
        version,
        (closedDatabase) => {
          if (
            state.connection === closedDatabase ||
            state.promise === opening
          ) {
            state.promise = null;
          }
          dropDatabase(state, closedDatabase);
        },
        onCreated,
        createStore,
      ).then((openedDatabase) => {
        state.connection = openedDatabase;
        return openedDatabase;
      });
      state.promise = opening.catch((cause: unknown): never => {
        state.promise = null;
        throw cause;
      });
    }
    return state.promise;
  };
  const queueDatabase = (): Promise<IDBDatabase> =>
    database(
      queueState,
      databaseName,
      DATABASE_VERSION,
      (upgradingDatabase) => {
        if (upgradingDatabase.objectStoreNames.contains(STORE_NAME)) return;
        const store = upgradingDatabase.createObjectStore(STORE_NAME, {
          autoIncrement: true,
        });
        store.createIndex(ID_INDEX_NAME, ID_KEY_PATH, { unique: true });
      },
      () => {
        created = true;
      },
    );
  const auditDatabase = (): Promise<IDBDatabase> =>
    database(
      auditState,
      AUDIT_DATABASE_NAME,
      AUDIT_DATABASE_VERSION,
      (upgradingDatabase) => {
        if (!upgradingDatabase.objectStoreNames.contains(AUDIT_STORE_NAME)) {
          upgradingDatabase.createObjectStore(AUDIT_STORE_NAME, {
            keyPath: 'id',
          });
        }
      },
      () => undefined,
    );
  const runTransaction = async <T>(
    loadDatabase: () => Promise<IDBDatabase>,
    state: DatabaseState,
    mode: IDBTransactionMode,
    scope: ReadonlyArray<string>,
    operation: (transaction: IDBTransaction) => Promise<T>,
  ): Promise<T> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const db = await loadDatabase();
      let transaction: IDBTransaction;
      try {
        transaction =
          mode === 'readwrite'
            ? createReadwriteTransaction(db, scope)
            : db.transaction(scope as string[], mode);
      } catch (cause: unknown) {
        if (!isInvalidStateError(cause) || attempt === 1) throw cause;
        dropDatabase(state, db);
        continue;
      }
      return operation(transaction);
    }
    throw new Error('Failed to create an IndexedDB transaction.');
  };

  return {
    putAction: async (action) => {
      await runTransaction(
        queueDatabase,
        queueState,
        'readwrite',
        [STORE_NAME],
        (transaction) =>
          Promise.all([
            upsertInTransaction(transaction, action),
            transactionDone(transaction),
          ]).then(() => undefined),
      );
    },
    listActions: async () => {
      return runTransaction(
        queueDatabase,
        queueState,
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
        auditDatabase,
        auditState,
        'readwrite',
        [AUDIT_STORE_NAME],
        (transaction) =>
          Promise.all([
            transaction.objectStore(AUDIT_STORE_NAME).put(audit),
            transactionDone(transaction),
          ]).then(() => undefined),
      );
      await runTransaction(
        queueDatabase,
        queueState,
        'readwrite',
        [STORE_NAME],
        (transaction) =>
          Promise.all([
            removeInTransaction(transaction, id),
            transactionDone(transaction),
          ]).then(() => undefined),
      );
    },
    listSubmitRemovalAudits: async () =>
      runTransaction(
        auditDatabase,
        auditState,
        'readonly',
        [AUDIT_STORE_NAME],
        async (transaction) =>
          (await requestToPromise(
            transaction.objectStore(AUDIT_STORE_NAME).getAll(),
          )) as SubmitRemovalAuditRecord[],
      ),
    deleteSubmitRemovalAudits: async (ids) => {
      if (ids.length === 0) return;
      await runTransaction(
        auditDatabase,
        auditState,
        'readwrite',
        [AUDIT_STORE_NAME],
        (transaction) => {
          const store = transaction.objectStore(AUDIT_STORE_NAME);
          for (const id of ids) store.delete(id);
          return transactionDone(transaction);
        },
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

export const durableAcceptedConsoleActionStore = createDurableSubmitQueueStore(
  () => (typeof indexedDB === 'undefined' ? null : indexedDB),
  'console-accepted-actions',
);
