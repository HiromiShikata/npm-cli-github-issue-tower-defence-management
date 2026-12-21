import { IDBFactory } from 'fake-indexeddb';
import {
  deleteConsoleDetails,
  readConsoleDetailRevision,
  readStoredConsoleDetail,
  readStoredConsoleLists,
  replaceAllConsoleDetails,
  writeConsoleDetailRevision,
  writeConsoleDetails,
  writeStoredConsoleLists,
} from './consoleDeviceStore';
import {
  CONSOLE_SYNC_DATABASE_NAME,
  CONSOLE_SYNC_DATABASE_VERSION,
  openConsoleSyncDatabase,
} from './consoleSyncDatabase';

const stored = (pjcode: string, revision: number) => ({
  pjcode,
  revision,
  tabs: {
    prs: {
      document: { statusOptions: [] },
      hasItems: true,
      order: ['a'],
      rows: { a: { projectItemId: 'a', title: `${pjcode} ${revision}` } },
    },
  },
});

describe('console device store', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  it('keeps the lists of each project apart and returns the latest write', async () => {
    await writeStoredConsoleLists(stored('acme', 1));
    await writeStoredConsoleLists(stored('other', 5));
    await writeStoredConsoleLists(stored('acme', 2));
    expect(await readStoredConsoleLists('acme')).toEqual(stored('acme', 2));
    expect(await readStoredConsoleLists('other')).toEqual(stored('other', 5));
    expect(await readStoredConsoleLists('missing')).toBeNull();
  });

  it('stores details per project and removes only the named ones', async () => {
    await writeConsoleDetails('acme', [
      { projectItemId: 'a', revision: 1, detail: { body: 'A' } },
      { projectItemId: 'b', revision: 1, detail: { body: 'B' } },
    ]);
    await writeConsoleDetails('other', [
      { projectItemId: 'a', revision: 1, detail: { body: 'O' } },
    ]);
    await deleteConsoleDetails('acme', ['a']);
    expect(await readStoredConsoleDetail('acme', 'a')).toBeNull();
    expect(await readStoredConsoleDetail('acme', 'b')).toEqual({
      pjcode: 'acme',
      projectItemId: 'b',
      revision: 1,
      detail: { body: 'B' },
    });
    expect(await readStoredConsoleDetail('other', 'a')).not.toBeNull();
  });

  it('replaces only the details of the given project', async () => {
    await writeConsoleDetails('acme', [
      { projectItemId: 'a', revision: 1, detail: {} },
    ]);
    await writeConsoleDetails('other', [
      { projectItemId: 'a', revision: 1, detail: {} },
    ]);
    await replaceAllConsoleDetails('acme');
    expect(await readStoredConsoleDetail('acme', 'a')).toBeNull();
    expect(await readStoredConsoleDetail('other', 'a')).not.toBeNull();
  });

  it('stores the detail revision per project', async () => {
    expect(await readConsoleDetailRevision('acme')).toBeNull();
    await writeConsoleDetailRevision('acme', 42);
    expect(await readConsoleDetailRevision('acme')).toBe(42);
    expect(await readConsoleDetailRevision('other')).toBeNull();
  });

  it('upgrades the earlier schema by dropping its obsolete stores', async () => {
    const factory = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
      const request = factory.open(CONSOLE_SYNC_DATABASE_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('outbox', { keyPath: 'actionId' });
        request.result.createObjectStore('lists', { keyPath: ['pjcode'] });
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
    const database = await openConsoleSyncDatabase(factory);
    expect(database.version).toBe(CONSOLE_SYNC_DATABASE_VERSION);
    expect(Array.from(database.objectStoreNames).sort()).toEqual([
      'projectDetailSyncState',
      'projectDetails',
      'projectLists',
    ]);
    database.close();
  });
});
