import {
  CONSOLE_SYNC_DATABASE_NAME,
  CONSOLE_SYNC_DATABASE_VERSION,
  CONSOLE_SYNC_STORE_NAMES,
  deleteLegacyConsoleDatabase,
  openConsoleSyncDatabase,
} from './consoleSyncDatabase';

describe('console sync database', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('opens the versioned database with every contract store and key path', async () => {
    const database = await openConsoleSyncDatabase();

    expect(CONSOLE_SYNC_DATABASE_NAME).toBe('tdpm-console-sync');
    expect(CONSOLE_SYNC_DATABASE_VERSION).toBe(1);
    expect([...database.objectStoreNames]).toEqual(
      expect.arrayContaining([...CONSOLE_SYNC_STORE_NAMES]),
    );
    expect(
      database.transaction('projects').objectStore('projects').keyPath,
    ).toBe('pjcode');
    expect(database.transaction('lists').objectStore('lists').keyPath).toEqual([
      'pjcode',
      'tab',
      'itemId',
    ]);
    expect(
      database.transaction('details').objectStore('details').keyPath,
    ).toEqual(['pjcode', 'projectItemId']);
    expect(
      database.transaction('comments').objectStore('comments').keyPath,
    ).toEqual(['pjcode', 'projectItemId', 'commentId']);
    expect(
      database.transaction('syncState').objectStore('syncState').keyPath,
    ).toEqual(['pjcode', 'stream']);
    expect(database.transaction('outbox').objectStore('outbox').keyPath).toBe(
      'actionId',
    );
    database.close();
  });

  it('awaits deletion of the legacy database and surfaces deletion failure', async () => {
    const deleteDatabase = jest.spyOn(indexedDB, 'deleteDatabase');
    deleteDatabase.mockImplementation(() => {
      const request = {} as IDBOpenDBRequest;
      queueMicrotask(() => request.onsuccess?.(new Event('success')));
      return request;
    });

    await expect(deleteLegacyConsoleDatabase()).resolves.toBeUndefined();
    expect(deleteDatabase).toHaveBeenCalledWith('tdpm-console-offline');

    deleteDatabase.mockImplementation(() => {
      const request = {} as IDBOpenDBRequest;
      queueMicrotask(() => request.onerror?.(new Event('error')));
      return request;
    });
    await expect(deleteLegacyConsoleDatabase()).rejects.toThrow();
  });

  it('rejects a blocked open with a retryable typed error instead of staying pending', async () => {
    const openRequest = {} as IDBOpenDBRequest;
    const factory = {
      open: jest.fn(() => openRequest),
    } as unknown as IDBFactory;
    const opening = openConsoleSyncDatabase(factory);

    openRequest.onblocked?.(new Event('blocked') as IDBVersionChangeEvent);

    await expect(opening).rejects.toMatchObject({
      name: 'ConsoleSyncDatabaseBlockedError',
      retryable: true,
    });
  });

  it('closes a connection that succeeds after a blocked open was rejected', async () => {
    const openRequest = {} as IDBOpenDBRequest;
    const database = {
      objectStoreNames: { contains: () => true },
      close: jest.fn(),
    } as unknown as IDBDatabase;
    Object.defineProperty(openRequest, 'result', {
      configurable: true,
      value: database,
    });
    const factory = {
      open: jest.fn(() => openRequest),
    } as unknown as IDBFactory;
    const opening = openConsoleSyncDatabase(factory);

    openRequest.onblocked?.(new Event('blocked') as IDBVersionChangeEvent);
    await expect(opening).rejects.toMatchObject({
      name: 'ConsoleSyncDatabaseBlockedError',
    });

    openRequest.onsuccess?.(new Event('success'));
    expect(database.close).toHaveBeenCalledTimes(1);
  });

  it('closes an open connection on versionchange', async () => {
    const database = await openConsoleSyncDatabase();
    const close = jest.spyOn(database, 'close');

    database.onversionchange?.(
      new Event('versionchange') as IDBVersionChangeEvent,
    );

    expect(close).toHaveBeenCalled();
  });
});
