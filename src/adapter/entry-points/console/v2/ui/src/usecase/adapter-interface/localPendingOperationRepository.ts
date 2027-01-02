import type { ProjectOrItemPendingOperation } from '../../domain/PendingOperation';

export type PendingOperationValueOperation = ProjectOrItemPendingOperation;

export type LocalPendingOperationRepository = {
  listByProject: (pjcode: string) => Promise<PendingOperationValueOperation[]>;
  find: (
    pjcode: string,
    operationId: string,
  ) => Promise<PendingOperationValueOperation | undefined>;
  save: (
    pjcode: string,
    operation: PendingOperationValueOperation,
  ) => Promise<void>;
  delete: (pjcode: string, operationId: string) => Promise<void>;
};
