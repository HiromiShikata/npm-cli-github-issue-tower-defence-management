export class AttachmentFilesMissingError extends Error {
  constructor(
    message =
      'The attachment files for this task are no longer stored in this browser. Discard this entry and create the task again.',
  ) {
    super(message);
    this.name = 'AttachmentFilesMissingError';
  }
}

const DATABASE_NAME = 'console-attachments';
const DATABASE_VERSION = 1;
const STORE_NAME = 'files';

type StoredAttachment = {
  name: string;
  type: string;
  blob: Blob;
};

export type AttachmentBlobStore = {
  putAttachments: (actionId: string, files: File[]) => Promise<void>;
  loadAttachments: (actionId: string, count: number) => Promise<File[]>;
  deleteAttachments: (actionId: string) => Promise<void>;
};

const keyOf = (actionId: string, index: number): string =>
  `${actionId}/${index}`;

const prefixOf = (actionId: string): string => `${actionId}/`;

const requestToPromise = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open attachment storage.'));
  });

const transactionDone = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });

const openDatabase = (
  factory: IDBFactory,
  onClose: (database: IDBDatabase) => void,
): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onclose = () => onClose(database);
      database.onversionchange = () => {
        database.close();
        onClose(database);
      };
      resolve(database);
    };
    request.onerror = () => reject(request.error);
  });

export const createAttachmentBlobStore = (
  getFactory: () => IDBFactory | null,
): AttachmentBlobStore => {
  let databasePromise: Promise<IDBDatabase> | null = null;
  let databaseConnection: IDBDatabase | null = null;
  const dropDatabase = (database: IDBDatabase): void => {
    if (databaseConnection === database) {
      databaseConnection = null;
      databasePromise = null;
    }
    database.close();
  };
  const database = (): Promise<IDBDatabase> => {
    const factory = getFactory();
    if (factory === null) {
      return Promise.reject(
        new Error(
          'This browser does not provide IndexedDB, so attachments cannot be saved.',
        ),
      );
    }
    if (databasePromise === null) {
      let opening: Promise<IDBDatabase>;
      opening = openDatabase(factory, (closedDatabase) => {
        if (
          databaseConnection === closedDatabase ||
          databasePromise === opening
        ) {
          databasePromise = null;
        }
        dropDatabase(closedDatabase);
      }).then((openedDatabase) => {
        databaseConnection = openedDatabase;
        return openedDatabase;
      });
      databasePromise = opening.catch((error: unknown) => {
        databasePromise = null;
        throw error;
      });
    }
    return databasePromise;
  };
  const isInvalidStateError = (cause: unknown): boolean =>
    cause instanceof DOMException && cause.name === 'InvalidStateError';
  const runTransaction = async <T>(
    mode: IDBTransactionMode,
    operation: (transaction: IDBTransaction) => Promise<T>,
  ): Promise<T> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const db = await database();
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(STORE_NAME, mode);
      } catch (cause: unknown) {
        if (!isInvalidStateError(cause) || attempt === 1) throw cause;
        dropDatabase(db);
        continue;
      }
      return operation(transaction);
    }
    throw new Error('Failed to create an IndexedDB transaction.');
  };

  return {
    putAttachments: async (actionId, files) => {
      await runTransaction('readwrite', async (transaction) => {
        const store = transaction.objectStore(STORE_NAME);
        files.forEach((file, index) => {
          const stored: StoredAttachment = {
            name: file.name,
            type: file.type,
            blob: file,
          };
          store.put(stored, keyOf(actionId, index));
        });
        await transactionDone(transaction);
      });
    },
    loadAttachments: async (actionId, count) => {
      return runTransaction('readonly', async (transaction) => {
        const store = transaction.objectStore(STORE_NAME);
        const loaded: File[] = [];
        for (let index = 0; index < count; index += 1) {
          const stored = (await requestToPromise(
            store.get(keyOf(actionId, index)),
          )) as StoredAttachment | undefined;
          if (stored === undefined) {
            throw new AttachmentFilesMissingError();
          }
          loaded.push(
            new File([stored.blob], stored.name, { type: stored.type }),
          );
        }
        return loaded;
      });
    },
    deleteAttachments: async (actionId) => {
      await runTransaction('readwrite', async (transaction) => {
        const store = transaction.objectStore(STORE_NAME);
        const range = IDBKeyRange.bound(
          prefixOf(actionId),
          `${prefixOf(actionId)}￿`,
        );
        store.delete(range);
        await transactionDone(transaction);
      });
    },
  };
};

export const attachmentBlobStore = createAttachmentBlobStore(() =>
  typeof indexedDB === 'undefined' ? null : indexedDB,
);
