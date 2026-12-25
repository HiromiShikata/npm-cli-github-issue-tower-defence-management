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
});
