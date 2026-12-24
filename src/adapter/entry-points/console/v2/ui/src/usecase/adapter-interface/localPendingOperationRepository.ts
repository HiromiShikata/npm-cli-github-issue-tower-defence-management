import type { PendingOperation } from '../../domain/PendingOperation';
export type LocalPendingOperationRepository = {
  listByProject: (pjcode: string) => Promise<PendingOperation[]>;
  find: (
    pjcode: string,
    operationId: string,
  ) => Promise<PendingOperation | undefined>;
  save: (pjcode: string, operation: PendingOperation) => Promise<void>;
  delete: (pjcode: string, operationId: string) => Promise<void>;
};
