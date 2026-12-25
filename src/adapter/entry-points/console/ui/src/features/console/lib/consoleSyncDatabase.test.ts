import { IDBFactory } from 'fake-indexeddb';
import {
  CONSOLE_SYNC_DATABASE_NAME,
  openConsoleSyncDatabase,
} from './consoleSyncDatabase';

describe('openConsoleSyncDatabase', () => {
  it('opens the current schema with the three device stores', async () => {
    const factory = new IDBFactory();
    const database = await openConsoleSyncDatabase(factory);
    expect(database.name).toBe(CONSOLE_SYNC_DATABASE_NAME);
    expect(Array.from(database.objectStoreNames).sort()).toEqual([
      'projectDetailSyncState',
      'projectDetails',
      'projectLists',
    ]);
    database.close();
  });

  it('opens the sync database at most once for two consecutive reads', async () => {
    const factory = new IDBFactory();
    const open = jest.spyOn(factory, 'open');

    const firstDatabase = await openConsoleSyncDatabase(factory);
    firstDatabase.close();
    const secondDatabase = await openConsoleSyncDatabase(factory);
    secondDatabase.close();

    expect(open).toHaveBeenCalledTimes(1);
  });

  it('reopens the cached database after it fires its close event', async () => {
    const factory = new IDBFactory();
    const open = jest.spyOn(factory, 'open');

    const firstDatabase = await openConsoleSyncDatabase(factory);
    firstDatabase.onclose?.(new Event('close'));
    await openConsoleSyncDatabase(factory);

    expect(open).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: 'version change',
      trigger: (database: IDBDatabase) =>
        database.onversionchange?.(
          new Event('versionchange') as IDBVersionChangeEvent,
        ),
    },
  ])(
    'clears the cached database after $name and closes the connection',
    async ({ trigger }) => {
      const factory = new IDBFactory();
      const close = jest.spyOn(IDBDatabase.prototype, 'close');

      try {
        const firstDatabase = await openConsoleSyncDatabase(factory);
        trigger(firstDatabase);
        await openConsoleSyncDatabase(factory);

        expect(close).toHaveBeenCalledTimes(1);
      } finally {
        close.mockRestore();
      }
    },
  );

  it.each([{ error: new Error('first open failed') }])(
    'rejects and retries after an open failure',
    async ({ error }) => {
      let openCount = 0;
      const factory = {
        open: jest.fn(() => {
          openCount += 1;
          const request = {
            error,
            onerror: null,
            onsuccess: null,
            onupgradeneeded: null,
            onblocked: null,
            result: {
              close: jest.fn(),
              onclose: null,
              onversionchange: null,
            } as unknown as IDBDatabase,
          } as unknown as IDBOpenDBRequest;
          queueMicrotask(() => {
            if (openCount === 1) request.onerror?.(new Event('error'));
            else request.onsuccess?.(new Event('success'));
          });
          return request;
        }),
      } as unknown as IDBFactory;

      await expect(openConsoleSyncDatabase(factory)).rejects.toBe(error);
      await expect(openConsoleSyncDatabase(factory)).resolves.toBeDefined();
      expect(openCount).toBe(2);
    },
  );
});
