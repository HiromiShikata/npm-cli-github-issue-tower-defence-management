import { IDBDatabase, IDBFactory } from 'fake-indexeddb';
import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import { createSubmitRemovalAuditRecord } from './clientDiagnostics';
import {
  createDurableSubmitQueueStore,
  type DurableSubmitQueueStore,
  migrateLegacySubmitStorage,
} from './durableSubmitQueueStore';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

const DELIVERY_LEGACY_KEY = 'console-action-delivery-queue';
const OFFLINE_LEGACY_KEY = 'console-offline-action-queue';

const makeAction = (
  id: string,
  message: string = `message ${id}`,
): ConsoleOfflineQueuedAction => ({
  id,
  actionId: `action-${id}`,
  message,
  color: 'green',
  enqueuedAt: 1_700_000_000_000,
  itemUrl: 'https://github.com/acme/repo/issues/1',
  projectItemId: 'PVTI_item_1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'acme/repo',
  isPr: false,
  apiPath: '/api/comment',
  requestBody: { body: message },
});

const listIds = async (store: DurableSubmitQueueStore): Promise<string[]> =>
  (await store.listActions()).map((action) => action.id);

describe('durableSubmitQueueStore', () => {
  it.each([
    [
      'putAction',
      async (store: DurableSubmitQueueStore) =>
        store.putAction(makeAction('closed-put')),
    ],
    [
      'listActions',
      async (store: DurableSubmitQueueStore) => store.listActions(),
    ],
    [
      'removeAction',
      async (store: DurableSubmitQueueStore) =>
        store.removeAction(
          'closed-remove',
          createSubmitRemovalAuditRecord('closed-remove', 'test'),
        ),
    ],
  ])(
    'reopens the cached database after it closes before %s',
    async (_operation, operation) => {
      const factory = new IDBFactory();
      const openSpy = jest.spyOn(factory, 'open');
      const store = createDurableSubmitQueueStore(() => factory);
      await store.putAction(makeAction('closed-remove'));
      const firstDatabase = openSpy.mock.results[0]?.value
        .result as IDBDatabase;
      firstDatabase.close();
      const originalTransaction = IDBDatabase.prototype.transaction;
      const transactionSpy = jest
        .spyOn(IDBDatabase.prototype, 'transaction')
        .mockImplementation(function (
          this: IDBDatabase,
          ...args: Parameters<IDBDatabase['transaction']>
        ) {
          if (this === firstDatabase) {
            throw new DOMException('database is closing', 'InvalidStateError');
          }
          return originalTransaction.apply(this, args);
        });

      try {
        await operation(store);
        expect(
          openSpy.mock.calls.filter(
            ([databaseName]) => databaseName === 'console-submit-queue',
          ),
        ).toHaveLength(2);
        if (_operation === 'removeAction') {
          expect(await listIds(store)).not.toContain('closed-remove');
        } else {
          expect(await listIds(store)).toContain('closed-remove');
        }
      } finally {
        transactionSpy.mockRestore();
      }
    },
  );

  it('retries a put once when its transaction throws InvalidStateError', async () => {
    const factory = new IDBFactory();
    const store = createDurableSubmitQueueStore(() => factory);
    const originalTransaction = IDBDatabase.prototype.transaction;
    let transactionCalls = 0;
    const transactionSpy = jest
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(function (
        this: IDBDatabase,
        ...args: Parameters<IDBDatabase['transaction']>
      ) {
        transactionCalls += 1;
        if (transactionCalls === 1) {
          throw new DOMException('database is closing', 'InvalidStateError');
        }
        return originalTransaction.apply(this, args);
      });

    try {
      await store.putAction(makeAction('retry-put'));
    } finally {
      transactionSpy.mockRestore();
    }

    expect(transactionCalls).toBe(2);
    expect(await listIds(store)).toEqual(['retry-put']);
  });

  it('removes an action after retrying a transaction that throws InvalidStateError once', async () => {
    const factory = new IDBFactory();
    const openSpy = jest.spyOn(factory, 'open');
    const store = createDurableSubmitQueueStore(() => factory);
    await store.putAction(makeAction('retry-remove'));
    const originalTransaction = IDBDatabase.prototype.transaction;
    const firstOpenedDatabase = openSpy.mock.results[0]?.value
      .result as IDBDatabase;
    firstOpenedDatabase.close();
    const transactionSpy = jest
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(function (
        this: IDBDatabase,
        ...args: Parameters<IDBDatabase['transaction']>
      ) {
        if (this === firstOpenedDatabase) {
          throw new DOMException('database is closing', 'InvalidStateError');
        }
        return originalTransaction.apply(this, args);
      });

    try {
      await store.removeAction(
        'retry-remove',
        createSubmitRemovalAuditRecord('retry-remove', 'test'),
      );
    } finally {
      transactionSpy.mockRestore();
      openSpy.mockRestore();
    }

    expect(await listIds(store)).not.toContain('retry-remove');
  });

  it.each([
    ['listActions', (store: DurableSubmitQueueStore) => store.listActions()],
    [
      'putAction',
      (store: DurableSubmitQueueStore) =>
        store.putAction(makeAction('retry-error')),
    ],
    [
      'removeAction',
      (store: DurableSubmitQueueStore) =>
        store.removeAction(
          'retry-error',
          createSubmitRemovalAuditRecord('retry-error', 'test'),
        ),
    ],
  ])(
    'rejects %s when both transaction attempts throw InvalidStateError',
    async (_operation, operation) => {
      const store = createDurableSubmitQueueStore(() => new IDBFactory());
      const failure = new DOMException(
        'database is closing',
        'InvalidStateError',
      );
      const transactionSpy = jest
        .spyOn(IDBDatabase.prototype, 'transaction')
        .mockImplementation(() => {
          throw failure;
        });

      try {
        await expect(operation(store)).rejects.toBe(failure);
      } finally {
        transactionSpy.mockRestore();
      }
    },
  );

  it.each([
    [
      'putAction',
      async (store: DurableSubmitQueueStore) =>
        store.putAction(makeAction('error-put')),
    ],
    [
      'listActions',
      async (store: DurableSubmitQueueStore) => store.listActions(),
    ],
    [
      'removeAction',
      async (store: DurableSubmitQueueStore) =>
        store.removeAction(
          'error-remove',
          createSubmitRemovalAuditRecord('error-remove', 'test'),
        ),
    ],
  ])(
    'rethrows a non-InvalidStateError from %s',
    async (_operation, operation) => {
      const store = createDurableSubmitQueueStore(() => new IDBFactory());
      const failure = new Error('transaction refused');
      const transactionSpy = jest
        .spyOn(IDBDatabase.prototype, 'transaction')
        .mockImplementation(() => {
          throw failure;
        });

      try {
        await expect(operation(store)).rejects.toBe(failure);
      } finally {
        transactionSpy.mockRestore();
      }
    },
  );

  it('lists a put action back with its full content', async () => {
    const store = createDurableSubmitQueueStore(() => new IDBFactory());
    const action = makeAction('a');

    await store.putAction(action);

    expect(await store.listActions()).toEqual([action]);
  });

  it('replaces an action put again with the same id in place, keeping its press position', async () => {
    const store = createDurableSubmitQueueStore(() => new IDBFactory());
    await store.putAction(makeAction('a', 'first a'));
    await store.putAction(makeAction('b', 'b'));

    await store.putAction(makeAction('a', 'updated a'));

    expect(
      (await store.listActions()).map((action) => ({
        id: action.id,
        message: action.message,
      })),
    ).toEqual([
      { id: 'a', message: 'updated a' },
      { id: 'b', message: 'b' },
    ]);
  });

  it('lists actions in press order, with a later press after an earlier one', async () => {
    const store = createDurableSubmitQueueStore(() => new IDBFactory());
    await store.putAction(makeAction('first'));
    await store.putAction(makeAction('second'));
    await store.putAction(makeAction('third'));

    expect(await listIds(store)).toEqual(['first', 'second', 'third']);
  });

  it('removes only the action with the given id', async () => {
    const store = createDurableSubmitQueueStore(() => new IDBFactory());
    await store.putAction(makeAction('a'));
    await store.putAction(makeAction('b'));

    await store.removeAction('a', createSubmitRemovalAuditRecord('a', 'test'));

    expect(await listIds(store)).toEqual(['b']);
  });

  it('lists the same actions in the same order from a new store instance on the same factory, as after a browser restart', async () => {
    const factory = new IDBFactory();
    const before = createDurableSubmitQueueStore(() => factory);
    await before.putAction(makeAction('a'));
    await before.putAction(makeAction('b'));
    await before.putAction(makeAction('c'));

    const afterRestart = createDurableSubmitQueueStore(() => factory);

    expect(await afterRestart.listActions()).toEqual([
      makeAction('a'),
      makeAction('b'),
      makeAction('c'),
    ]);
  });

  it('rejects the put when its transaction aborts, instead of resolving', async () => {
    const factory = new IDBFactory();
    const store = createDurableSubmitQueueStore(() => factory);
    const originalTransaction = IDBDatabase.prototype.transaction;
    const abortingTransaction = jest
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(function (
        this: IDBDatabase,
        ...args: Parameters<IDBDatabase['transaction']>
      ) {
        const transaction = originalTransaction.apply(this, args);
        transaction.abort();
        return transaction;
      });

    try {
      await expect(store.putAction(makeAction('a'))).rejects.toBeDefined();
    } finally {
      abortingTransaction.mockRestore();
    }

    expect(await listIds(store)).toEqual([]);
  });
});

type InMemoryStoreOptions = {
  failPutForId?: string;
};

const makeInMemoryStore = (
  options: InMemoryStoreOptions = {},
): DurableSubmitQueueStore => {
  const actions = new Map<string, ConsoleOfflineQueuedAction>();
  return {
    putAction: async (action) => {
      if (action.id === options.failPutForId) {
        throw new Error(`put refused for ${action.id}`);
      }
      actions.set(action.id, action);
    },
    listActions: async () => Array.from(actions.values()),
    removeAction: async (id) => {
      actions.delete(id);
    },
    listSubmitRemovalAudits: async () => [],
    deleteSubmitRemovalAudits: async () => undefined,
  };
};

const makeLegacyStorage = (entries: Record<string, string>) => {
  const items = new Map<string, string>(Object.entries(entries));
  return {
    items,
    storage: {
      getItem: (key: string): string | null => items.get(key) ?? null,
      removeItem: (key: string): void => {
        items.delete(key);
      },
    },
  };
};

type MigrationCase = {
  name: string;
  seededIds: string[];
  failPutForId?: string;
  deliveryRaw?: string;
  offlineRaw?: string;
  expected: {
    migration: { migratedCount: number } | { rejected: true };
    listedIds: string[];
    remainingLegacyKeys: string[];
  };
};

const migrationCases: MigrationCase[] = [
  {
    name: 'both legacy keys: each id migrates once, in order, and both keys are removed',
    seededIds: [],
    deliveryRaw: JSON.stringify([makeAction('a'), makeAction('b')]),
    offlineRaw: JSON.stringify([makeAction('b'), makeAction('c')]),
    expected: {
      migration: { migratedCount: 3 },
      listedIds: ['a', 'b', 'c'],
      remainingLegacyKeys: [],
    },
  },
  {
    name: 'only the delivery key: its entries migrate in order and the key is removed',
    seededIds: [],
    deliveryRaw: JSON.stringify([makeAction('a'), makeAction('b')]),
    expected: {
      migration: { migratedCount: 2 },
      listedIds: ['a', 'b'],
      remainingLegacyKeys: [],
    },
  },
  {
    name: 'only the offline key: its entries migrate in order and the key is removed',
    seededIds: [],
    offlineRaw: JSON.stringify([makeAction('x'), makeAction('y')]),
    expected: {
      migration: { migratedCount: 2 },
      listedIds: ['x', 'y'],
      remainingLegacyKeys: [],
    },
  },
  {
    name: 'an id already in the store is skipped and keeps its original position',
    seededIds: ['b'],
    deliveryRaw: JSON.stringify([makeAction('a'), makeAction('b')]),
    offlineRaw: JSON.stringify([makeAction('c')]),
    expected: {
      migration: { migratedCount: 2 },
      listedIds: ['b', 'a', 'c'],
      remainingLegacyKeys: [],
    },
  },
  {
    name: 'no legacy keys: nothing migrates and nothing is removed',
    seededIds: [],
    expected: {
      migration: { migratedCount: 0 },
      listedIds: [],
      remainingLegacyKeys: [],
    },
  },
  {
    name: 'a refused put keeps every legacy key and rejects',
    seededIds: [],
    failPutForId: 'b',
    deliveryRaw: JSON.stringify([makeAction('a'), makeAction('b')]),
    offlineRaw: JSON.stringify([makeAction('c')]),
    expected: {
      migration: { rejected: true },
      listedIds: ['a'],
      remainingLegacyKeys: [DELIVERY_LEGACY_KEY, OFFLINE_LEGACY_KEY],
    },
  },
  {
    name: 'malformed JSON in the delivery key rejects and keeps that key',
    seededIds: [],
    deliveryRaw: '[{"id":"a",',
    offlineRaw: JSON.stringify([makeAction('c')]),
    expected: {
      migration: { rejected: true },
      listedIds: [],
      remainingLegacyKeys: [DELIVERY_LEGACY_KEY, OFFLINE_LEGACY_KEY],
    },
  },
  {
    name: 'malformed JSON in the offline key rejects and keeps that key, after the delivery key migrated',
    seededIds: [],
    deliveryRaw: JSON.stringify([makeAction('a')]),
    offlineRaw: '{not json',
    expected: {
      migration: { rejected: true },
      listedIds: ['a'],
      remainingLegacyKeys: [OFFLINE_LEGACY_KEY],
    },
  },
];

describe('migrateLegacySubmitStorage', () => {
  it('moves legacy entries into the store per the table, with counts, order, and legacy key removal', async () => {
    const results = [];

    for (const testCase of migrationCases) {
      const store = makeInMemoryStore({ failPutForId: testCase.failPutForId });
      for (const id of testCase.seededIds) {
        await store.putAction(makeAction(id));
      }
      const entries: Record<string, string> = {};
      if (testCase.deliveryRaw !== undefined) {
        entries[DELIVERY_LEGACY_KEY] = testCase.deliveryRaw;
      }
      if (testCase.offlineRaw !== undefined) {
        entries[OFFLINE_LEGACY_KEY] = testCase.offlineRaw;
      }
      const legacy = makeLegacyStorage(entries);

      const migration = await migrateLegacySubmitStorage(
        store,
        legacy.storage,
      ).then(
        (migratedCount): { migratedCount: number } | { rejected: true } => ({
          migratedCount,
        }),
        (): { migratedCount: number } | { rejected: true } => ({
          rejected: true,
        }),
      );

      results.push({
        name: testCase.name,
        migration,
        listedIds: await listIds(store),
        remainingLegacyKeys: Array.from(legacy.items.keys()),
      });
    }

    expect(results).toEqual(
      migrationCases.map((testCase) => ({
        name: testCase.name,
        ...testCase.expected,
      })),
    );
  });

  it('migrates nothing and duplicates nothing when run a second time after a successful migration', async () => {
    const store = makeInMemoryStore();
    const legacy = makeLegacyStorage({
      [DELIVERY_LEGACY_KEY]: JSON.stringify([makeAction('a')]),
      [OFFLINE_LEGACY_KEY]: JSON.stringify([makeAction('a'), makeAction('b')]),
    });

    const firstCount = await migrateLegacySubmitStorage(store, legacy.storage);
    const secondCount = await migrateLegacySubmitStorage(store, legacy.storage);

    expect({
      firstCount,
      secondCount,
      listedIds: await listIds(store),
      remainingLegacyKeys: Array.from(legacy.items.keys()),
    }).toEqual({
      firstCount: 2,
      secondCount: 0,
      listedIds: ['a', 'b'],
      remainingLegacyKeys: [],
    });
  });
});
