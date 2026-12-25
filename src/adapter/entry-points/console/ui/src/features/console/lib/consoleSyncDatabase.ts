export const CONSOLE_SYNC_DATABASE_NAME = 'tdpm-console-sync';
export const CONSOLE_SYNC_DATABASE_VERSION = 2;
export const CONSOLE_SYNC_STORE_NAMES = [
  'projectLists',
  'projectDetails',
  'projectDetailSyncState',
] as const;

const OBSOLETE_STORE_NAMES = [
  'projects',
  'lists',
  'details',
  'comments',
  'syncState',
  'outbox',
] as const;

export class ConsoleSyncDatabaseBlockedError extends Error {
  readonly retryable = true;
  constructor() {
    super('Console sync database open is blocked');
    this.name = 'ConsoleSyncDatabaseBlockedError';
  }
}

let legacyDeletion: Promise<void> | null = null;
const syncDatabases = new WeakMap<IDBFactory, Promise<IDBDatabase>>();

/**
 * Deletes the database used by the first offline attempt. It runs once per page
 * and never blocks opening the current database.
 */
export const deleteLegacyConsoleDatabase = (
  factory: IDBFactory = indexedDB,
): Promise<void> => {
  if (legacyDeletion !== null) return legacyDeletion;
  legacyDeletion = new Promise<void>((resolve) => {
    if (typeof factory.deleteDatabase !== 'function') {
      resolve();
      return;
    }
    const request = factory.deleteDatabase('tdpm-console-offline');
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
  return legacyDeletion;
};

export const openConsoleSyncDatabase = (
  factory: IDBFactory = indexedDB,
): Promise<IDBDatabase> => {
  void deleteLegacyConsoleDatabase(factory);
  const cachedDatabase = syncDatabases.get(factory);
  if (cachedDatabase !== undefined) return cachedDatabase;
  const openingDatabase = new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(
      CONSOLE_SYNC_DATABASE_NAME,
      CONSOLE_SYNC_DATABASE_VERSION,
    );
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of OBSOLETE_STORE_NAMES) {
        if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name);
      }
      if (!db.objectStoreNames.contains('projectLists'))
        db.createObjectStore('projectLists', { keyPath: 'pjcode' });
      if (!db.objectStoreNames.contains('projectDetails'))
        db.createObjectStore('projectDetails', {
          keyPath: ['pjcode', 'projectItemId'],
        });
      if (!db.objectStoreNames.contains('projectDetailSyncState'))
        db.createObjectStore('projectDetailSyncState', { keyPath: 'pjcode' });
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onclose = () => {
        if (syncDatabases.get(factory) === openingDatabase)
          syncDatabases.delete(factory);
      };
      const closeDatabase = database.close.bind(database);
      database.onversionchange = () => {
        closeDatabase();
        syncDatabases.delete(factory);
      };
      database.close = () => undefined;
      resolve(database);
    };
    request.onerror = () => {
      if (syncDatabases.get(factory) === openingDatabase)
        syncDatabases.delete(factory);
      reject(request.error ?? new Error('Console sync database open failed'));
    };
    request.onblocked = () => reject(new ConsoleSyncDatabaseBlockedError());
  });
  syncDatabases.set(factory, openingDatabase);
  void openingDatabase.catch(() => {
    if (syncDatabases.get(factory) === openingDatabase)
      syncDatabases.delete(factory);
  });
  return openingDatabase;
};
