import { liveQuery } from 'dexie';
import type { SyncWorkerSignalSource } from './syncWorkerSignal';

type PendingOperationSummary = { operationId: string; state: string };

export const createQueuedPendingOperationSignalSource = (
  listPendingOperations: () => Promise<readonly PendingOperationSummary[]>,
): SyncWorkerSignalSource => ({
  subscribe: (handler) => {
    const seenOperationIds = new Set<string>();
    const subscription = liveQuery(listPendingOperations).subscribe({
      next: (operations) => {
        for (const operation of operations) {
          if (
            operation.state !== 'Queued' ||
            seenOperationIds.has(operation.operationId)
          )
            continue;
          seenOperationIds.add(operation.operationId);
          handler({ kind: 'operationQueued' });
        }
      },
      error: (error) => console.error(error),
    });
    return () => subscription.unsubscribe();
  },
});
