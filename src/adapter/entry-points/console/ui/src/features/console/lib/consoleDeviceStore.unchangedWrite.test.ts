import { IDBFactory } from 'fake-indexeddb';
import {
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from './consoleDeviceStore';
import type { ConsoleStoredLists } from './consoleListSync';

const storedLists = (revision: number): ConsoleStoredLists => ({
  pjcode: 'acme',
  revision,
  tabs: {
    prs: {
      document: { statusOptions: [] },
      hasItems: false,
      order: [],
      rows: {},
    },
  },
});

describe('writeStoredConsoleLists revision writes', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    { name: 'the stored revision', attemptedRevision: 1, expectedPuts: 0 },
    { name: 'a newer revision', attemptedRevision: 2, expectedPuts: 1 },
  ])(
    'does not write again for $name and writes once for a different revision',
    async ({ attemptedRevision, expectedPuts }) => {
      await writeStoredConsoleLists(storedLists(1));
      const put = jest.spyOn(IDBObjectStore.prototype, 'put');

      await writeStoredConsoleLists(storedLists(attemptedRevision));

      expect(put).toHaveBeenCalledTimes(expectedPuts);
      expect(await readStoredConsoleLists('acme')).toEqual(
        storedLists(expectedPuts === 0 ? 1 : attemptedRevision),
      );
    },
  );
});
