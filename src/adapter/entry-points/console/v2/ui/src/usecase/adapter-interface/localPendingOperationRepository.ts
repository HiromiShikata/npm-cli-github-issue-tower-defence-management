import type {
  PendingOperationState,
  ProjectOrItemPendingOperation,
} from '../../domain/PendingOperation';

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
  /**
   * Atomically replaces a stored Queued operation with the given Sending one.
   * Returns false, and stores nothing, when the stored operation is missing or is no longer Queued.
   */
  claimQueued: (
    pjcode: string,
    operation: PendingOperationValueOperation,
  ) => Promise<boolean>;
  /**
   * Atomically deletes a stored Queued operation. Nothing is deleted when the stored operation is missing or not Queued.
   */
  deleteIfQueued: (
    pjcode: string,
    operationId: string,
  ) => Promise<ConditionalDeleteResult>;
};

export type ConditionalDeleteResult =
  | { kind: 'deleted' }
  | { kind: 'notFound' }
  | { kind: 'refused'; from: PendingOperationState };
