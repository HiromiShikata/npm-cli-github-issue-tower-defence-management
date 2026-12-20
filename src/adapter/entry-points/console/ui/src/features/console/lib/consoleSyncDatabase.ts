export const CONSOLE_SYNC_DATABASE_NAME = 'tdpm-console-sync';
export const CONSOLE_SYNC_DATABASE_VERSION = 1;
export const CONSOLE_SYNC_STORE_NAMES = [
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

export const deleteLegacyConsoleDatabase = (
  factory: IDBFactory = indexedDB,
): Promise<void> =>
  new Promise((resolve, reject) => {
    if (typeof factory.deleteDatabase !== 'function') {
      resolve();
      return;
    }
    const request = factory.deleteDatabase('tdpm-console-offline');
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(
        request.error ?? new Error('Legacy console database deletion failed'),
      );
    request.onblocked = () => reject(new ConsoleSyncDatabaseBlockedError());
  });

export const openConsoleSyncDatabase = async (
  factory: IDBFactory = indexedDB,
): Promise<IDBDatabase> => {
  if (typeof factory.deleteDatabase === 'function') {
    try {
      await deleteLegacyConsoleDatabase(factory);
    } catch (error) {
      if (!(error instanceof ConsoleSyncDatabaseBlockedError)) {
        console.error('Legacy console database deletion failed', error);
      }
    }
  }
  return new Promise((resolve, reject) => {
    let blocked = false;
    const request = factory.open(
      CONSOLE_SYNC_DATABASE_NAME,
      CONSOLE_SYNC_DATABASE_VERSION,
    );
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('projects'))
        db.createObjectStore('projects', { keyPath: 'pjcode' });
      if (!db.objectStoreNames.contains('lists'))
        db.createObjectStore('lists', { keyPath: ['pjcode', 'tab', 'itemId'] });
      if (!db.objectStoreNames.contains('details'))
        db.createObjectStore('details', {
          keyPath: ['pjcode', 'projectItemId'],
        });
      if (!db.objectStoreNames.contains('comments'))
        db.createObjectStore('comments', {
          keyPath: ['pjcode', 'projectItemId', 'commentId'],
        });
      if (!db.objectStoreNames.contains('syncState'))
        db.createObjectStore('syncState', { keyPath: ['pjcode', 'stream'] });
      if (!db.objectStoreNames.contains('outbox'))
        db.createObjectStore('outbox', { keyPath: 'actionId' });
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      if (blocked) {
        database.close();
        return;
      }
      resolve(database);
    };
    request.onerror = () =>
      reject(request.error ?? new Error('Console sync database open failed'));
    request.onblocked = () => {
      blocked = true;
      reject(new ConsoleSyncDatabaseBlockedError());
    };
  });
};
