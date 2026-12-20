import { openConsoleSyncDatabase } from './consoleSyncDatabase';

export type ConsoleOutboxAction = {
  actionId: string;
  createdAt: number;
  idempotencyKey: string;
  payload: unknown;
  error?: string;
};

const readActions = async (
  database: IDBDatabase,
): Promise<ConsoleOutboxAction[]> =>
  new Promise((resolve, reject) => {
    const request = database
      .transaction('outbox')
      .objectStore('outbox')
      .getAll();
    request.onsuccess = () =>
      resolve(
        (request.result as ConsoleOutboxAction[]).sort(
          (a, b) => a.createdAt - b.createdAt,
        ),
      );
    request.onerror = () =>
      reject(request.error ?? new Error('Outbox read failed'));
  });

const putAction = async (
  database: IDBDatabase,
  action: ConsoleOutboxAction,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const transaction = database.transaction('outbox', 'readwrite');
    transaction.objectStore('outbox').put(action);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Outbox write failed'));
  });

const deleteAction = async (
  database: IDBDatabase,
  actionId: string,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const transaction = database.transaction('outbox', 'readwrite');
    transaction.objectStore('outbox').delete(actionId);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Outbox delete failed'));
  });

export const createConsoleOutbox = (
  input: { replay?: (action: ConsoleOutboxAction) => Promise<void> } = {},
) => {
  let database: IDBDatabase | null = null;
  const open = async (): Promise<IDBDatabase> => {
    if (database === null) {
      database = await openConsoleSyncDatabase();
      const actions = await readActions(database);
      for (const action of actions) {
        if (action.error !== undefined) {
          await putAction(database, {
            actionId: action.actionId,
            createdAt: action.createdAt,
            idempotencyKey: action.idempotencyKey,
            payload: action.payload,
          });
        }
      }
    }
    return database;
  };
  return {
    enqueue: async (action: ConsoleOutboxAction) => {
      const current = await open();
      const existing = (await readActions(current)).some(
        (item) => item.actionId === action.actionId,
      );
      if (!existing) await putAction(current, action);
      return action;
    },
    list: async () => readActions(await open()),
    close: async () => {
      database?.close();
      database = null;
    },
    replayPending: async () => {
      const current = await open();
      let failed = 0;
      for (const action of await readActions(current)) {
        try {
          await input.replay?.(action);
          await deleteAction(current, action.actionId);
        } catch (error) {
          failed++;
          await putAction(current, {
            ...action,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return { failed };
    },
  };
};
