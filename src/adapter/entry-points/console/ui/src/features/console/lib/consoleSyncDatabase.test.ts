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
});
