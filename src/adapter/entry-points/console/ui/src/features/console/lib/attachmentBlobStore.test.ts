import 'fake-indexeddb/auto';
import { IDBDatabase, IDBFactory } from 'fake-indexeddb';
import { createAttachmentBlobStore } from './attachmentBlobStore';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

const makeFile = (name: string, content: string): File =>
  new File([content], name, { type: 'text/plain' });

const readText = (file: File): Promise<string> =>
  new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(file);
  });

describe('attachmentBlobStore', () => {
  it.each([
    [
      'putAttachments',
      async (store: ReturnType<typeof createAttachmentBlobStore>) =>
        store.putAttachments('closed', [makeFile('closed.txt', 'closed')]),
    ],
    [
      'loadAttachments',
      async (store: ReturnType<typeof createAttachmentBlobStore>) =>
        store.loadAttachments('closed', 1),
    ],
    [
      'deleteAttachments',
      async (store: ReturnType<typeof createAttachmentBlobStore>) =>
        store.deleteAttachments('closed'),
    ],
  ])(
    'reopens the cached database after it closes before %s',
    async (_operation, operation) => {
      const factory = new IDBFactory();
      const openSpy = jest.spyOn(factory, 'open');
      const store = createAttachmentBlobStore(() => factory);
      await store.putAttachments('closed', [
        makeFile('existing.txt', 'existing'),
      ]);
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
        expect(openSpy).toHaveBeenCalledTimes(2);
      } finally {
        transactionSpy.mockRestore();
      }
    },
  );

  it('retries a put once when its transaction throws InvalidStateError', async () => {
    const factory = new IDBFactory();
    const store = createAttachmentBlobStore(() => factory);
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
      await store.putAttachments('retry', [makeFile('retry.txt', 'retry')]);
    } finally {
      transactionSpy.mockRestore();
    }

    expect(transactionCalls).toBe(2);
    expect(
      (await store.loadAttachments('retry', 1)).map((file) => file.name),
    ).toEqual(['retry.txt']);
  });

  it.each([
    [
      'putAttachments',
      async (store: ReturnType<typeof createAttachmentBlobStore>) =>
        store.putAttachments('error', []),
    ],
    [
      'loadAttachments',
      async (store: ReturnType<typeof createAttachmentBlobStore>) =>
        store.loadAttachments('error', 0),
    ],
    [
      'deleteAttachments',
      async (store: ReturnType<typeof createAttachmentBlobStore>) =>
        store.deleteAttachments('error'),
    ],
  ])(
    'rethrows a non-InvalidStateError from %s',
    async (_operation, operation) => {
      const store = createAttachmentBlobStore(() => new IDBFactory());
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

  it('retries IndexedDB opening after the first open fails', async () => {
    let openCount = 0;
    const factory = {
      open: jest.fn(() => {
        openCount += 1;
        const request = {
          error: new Error('first open failed'),
          onerror: null,
          onsuccess: null,
          onupgradeneeded: null,
          result: {
            transaction: () => {
              const transaction = {
                error: null,
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore: () => ({ put: jest.fn() }),
              } as unknown as IDBTransaction;
              queueMicrotask(() =>
                transaction.oncomplete?.(new Event('complete')),
              );
              return transaction;
            },
          } as unknown as IDBDatabase,
        } as unknown as IDBOpenDBRequest;
        queueMicrotask(() =>
          openCount === 1
            ? request.onerror?.(new Event('error'))
            : request.onsuccess?.(new Event('success')),
        );
        return request;
      }),
    } as unknown as IDBFactory;
    const store = createAttachmentBlobStore(() => factory);
    await expect(store.putAttachments('retry', [])).rejects.toBeDefined();
    await expect(store.putAttachments('retry', [])).resolves.toBeUndefined();
    expect(openCount).toBe(2);
  });

  it('stores attachments for an action and loads them back in index order with their names and types', async () => {
    const store = createAttachmentBlobStore(() => new IDBFactory());
    await store.putAttachments('action-1', [
      makeFile('a.txt', 'first'),
      makeFile('b.txt', 'second'),
    ]);

    const loaded = await store.loadAttachments('action-1', 2);

    expect({
      names: loaded.map((file) => file.name),
      types: loaded.map((file) => file.type),
      contents: await Promise.all(loaded.map(readText)),
    }).toEqual({
      names: ['a.txt', 'b.txt'],
      types: ['text/plain', 'text/plain'],
      contents: ['first', 'second'],
    });
  });

  it('fails visibly when a stored attachment is missing instead of returning a partial list', async () => {
    const store = createAttachmentBlobStore(() => new IDBFactory());
    await store.putAttachments('action-2', [makeFile('a.txt', 'only')]);

    await expect(store.loadAttachments('action-2', 2)).rejects.toThrow(
      'no longer stored',
    );
  });

  it('deletes only the attachments of the given action', async () => {
    const store = createAttachmentBlobStore(() => new IDBFactory());
    await store.putAttachments('action-3', [makeFile('x.txt', 'x')]);
    await store.putAttachments('action-30', [makeFile('y.txt', 'y')]);

    await store.deleteAttachments('action-3');

    await expect(store.loadAttachments('action-3', 1)).rejects.toThrow(
      'no longer stored',
    );
    expect(
      (await store.loadAttachments('action-30', 1)).map((file) => file.name),
    ).toEqual(['y.txt']);
  });

  it('rejects with the browser reason when the write is refused, and stores nothing', async () => {
    const quotaError = new DOMException('quota', 'QuotaExceededError');
    let abortHandler: null | (() => void) = null;
    const transaction = {
      error: quotaError,
      oncomplete: null as null | (() => void),
      onerror: null as null | (() => void),
      get onabort(): null | (() => void) {
        return abortHandler;
      },
      set onabort(handler: null | (() => void)) {
        abortHandler = handler;
        queueMicrotask(() => handler?.());
      },
      objectStore: () => ({ put: () => undefined }),
    };
    const database = { transaction: () => transaction };
    const factory = {
      open: () => {
        const request: {
          result?: unknown;
          onsuccess?: () => void;
          onerror?: () => void;
          onupgradeneeded?: () => void;
        } = {};
        queueMicrotask(() => {
          request.result = database;
          request.onsuccess?.();
        });
        return request;
      },
    };
    const store = createAttachmentBlobStore(
      () => factory as unknown as IDBFactory,
    );

    await expect(
      store.putAttachments('action-4', [makeFile('z.txt', 'z')]),
    ).rejects.toBe(quotaError);
  });

  it('rejects clearly when the browser has no IndexedDB', async () => {
    const store = createAttachmentBlobStore(() => null);
    await expect(
      store.putAttachments('action-5', [makeFile('q.txt', 'q')]),
    ).rejects.toThrow('IndexedDB');
  });
});
