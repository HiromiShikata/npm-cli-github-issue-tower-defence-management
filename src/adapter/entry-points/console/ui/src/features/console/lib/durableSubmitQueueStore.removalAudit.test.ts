import { IDBFactory } from 'fake-indexeddb';
import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import {
  createDurableSubmitQueueStore,
  type SubmitRemovalAuditRecord,
} from './durableSubmitQueueStore';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

const makeAction = (id: string): ConsoleOfflineQueuedAction => ({
  id,
  actionId: `action-${id}`,
  message: `message ${id}`,
  color: 'green',
  enqueuedAt: 1_700_000_000_000,
  itemUrl: 'https://github.com/acme/repo/issues/1',
  projectItemId: 'PVTI_item_1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'acme/repo',
  isPr: false,
  apiPath: '/api/comment',
  requestBody: { body: `message ${id}` },
});

const auditOf = (
  actionId: string,
  reason: string,
): SubmitRemovalAuditRecord => ({
  id: `audit-${actionId}-${reason}`,
  type: 'submit_removal_audit',
  actionId,
  reason,
  at: '2026-12-27T10:00:00.000Z',
  pageLoadId: 'page',
  bundleVersion: 'bundle',
});

const idsOf = async (
  store: ReturnType<typeof createDurableSubmitQueueStore>,
): Promise<string[]> => (await store.listActions()).map((action) => action.id);

const openDatabase = (factory: IDBFactory, name: string, version: number) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(name, version);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

describe('durableSubmitQueueStore removal audit', () => {
  it('removes the row and writes its audit record in one step', async () => {
    const factory = new IDBFactory();
    const store = createDurableSubmitQueueStore(() => factory);
    await store.putAction(makeAction('delivered'));

    await store.removeAction('delivered', auditOf('delivered', 'delivered'));

    expect(await idsOf(store)).toEqual([]);
    expect(await store.listSubmitRemovalAudits()).toEqual([
      auditOf('delivered', 'delivered'),
    ]);
  });

  it('writes the audit record even when the row is already gone', async () => {
    const factory = new IDBFactory();
    const store = createDurableSubmitQueueStore(() => factory);

    await store.removeAction('missing', auditOf('missing', 'undone'));

    expect(await store.listSubmitRemovalAudits()).toEqual([
      auditOf('missing', 'undone'),
    ]);
  });

  it('keeps the audit records across a new store instance on the same database', async () => {
    const factory = new IDBFactory();
    const first = createDurableSubmitQueueStore(() => factory);
    await first.putAction(makeAction('discarded'));
    await first.removeAction('discarded', auditOf('discarded', 'discarded'));

    const second = createDurableSubmitQueueStore(() => factory);

    expect(await second.listSubmitRemovalAudits()).toEqual([
      auditOf('discarded', 'discarded'),
    ]);
  });

  it('deletes only the audit records the server acknowledged', async () => {
    const factory = new IDBFactory();
    const store = createDurableSubmitQueueStore(() => factory);
    await store.removeAction('a', auditOf('a', 'delivered'));
    await store.removeAction('b', auditOf('b', 'delivered'));

    await store.deleteSubmitRemovalAudits([auditOf('a', 'delivered').id]);

    expect(await store.listSubmitRemovalAudits()).toEqual([
      auditOf('b', 'delivered'),
    ]);
  });

  it('keeps the queue at version 1 while storing audits in a separate database', async () => {
    const factory = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
      const request = factory.open('console-submit-queue', 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('submits', {
          autoIncrement: true,
        });
        store.createIndex('byId', 'id', { unique: true });
      };
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction('submits', 'readwrite');
        transaction
          .objectStore('submits')
          .add(makeAction('queued-before-upgrade'));
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
      request.onerror = () => reject(request.error);
    });

    const store = createDurableSubmitQueueStore(() => factory);

    expect(await idsOf(store)).toEqual(['queued-before-upgrade']);
    await store.removeAction(
      'queued-before-upgrade',
      auditOf('queued-before-upgrade', 'delivered'),
    );

    const queueDatabase = await openDatabase(
      factory,
      'console-submit-queue',
      1,
    );
    expect(Array.from(queueDatabase.objectStoreNames)).toEqual(['submits']);
    const remainingActions = await new Promise<unknown[]>((resolve, reject) => {
      const request = queueDatabase
        .transaction('submits', 'readonly')
        .objectStore('submits')
        .getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    queueDatabase.close();
    expect(remainingActions).toEqual([]);

    const auditDatabase = await openDatabase(
      factory,
      'console-submit-removal-audit',
      1,
    );
    expect(Array.from(auditDatabase.objectStoreNames)).toEqual([
      'submitRemovalAudits',
    ]);
    auditDatabase.close();
    expect(store.databaseWasCreated?.()).toBe(false);
  });

  it('keeps the queued row when the audit write fails', async () => {
    const factory = new IDBFactory();
    const store = createDurableSubmitQueueStore(() => factory);
    await store.putAction(makeAction('audit-failure'));
    const failure = new Error('audit write refused');
    const originalTransaction = IDBDatabase.prototype.transaction;
    const transactionSpy = jest
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(function (
        this: IDBDatabase,
        ...args: Parameters<IDBDatabase['transaction']>
      ) {
        if (this.name === 'console-submit-removal-audit') throw failure;
        return originalTransaction.apply(this, args);
      });

    try {
      await expect(
        store.removeAction(
          'audit-failure',
          auditOf('audit-failure', 'delivered'),
        ),
      ).rejects.toBe(failure);
    } finally {
      transactionSpy.mockRestore();
    }

    expect(await idsOf(store)).toEqual(['audit-failure']);
    expect(await store.listSubmitRemovalAudits()).toEqual([]);
  });

  it('keeps the audit when queue row deletion fails after the audit commits', async () => {
    const factory = new IDBFactory();
    const store = createDurableSubmitQueueStore(() => factory);
    await store.putAction(makeAction('delete-failure'));
    const audit = auditOf('delete-failure', 'delivered');
    const failure = new Error('queue delete refused');
    const originalTransaction = IDBDatabase.prototype.transaction;
    const transactionSpy = jest
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(function (
        this: IDBDatabase,
        ...args: Parameters<IDBDatabase['transaction']>
      ) {
        if (this.name === 'console-submit-queue' && args[1] === 'readwrite') {
          throw failure;
        }
        return originalTransaction.apply(this, args);
      });

    try {
      await expect(store.removeAction('delete-failure', audit)).rejects.toBe(
        failure,
      );
    } finally {
      transactionSpy.mockRestore();
    }

    expect(await idsOf(store)).toEqual(['delete-failure']);
    expect(await store.listSubmitRemovalAudits()).toEqual([audit]);
  });
});
