import type {
  PendingOperationValue,
  PROJECT_TARGETED_PENDING_OPERATION_KINDS,
} from '../../domain/PendingOperation';

type PendingOperationValueKind = PendingOperationValue['kind'];
type PendingOperationValuePayload = {
  [Kind in PendingOperationValueKind]: {
    kind: Kind;
    value: Omit<Extract<PendingOperationValue, { kind: Kind }>, 'kind'>;
  };
}[PendingOperationValueKind];

export type PendingOperationValueOperation = {
  [Kind in PendingOperationValueKind]: {
    operationId: string;
    projectItemId: Kind extends (typeof PROJECT_TARGETED_PENDING_OPERATION_KINDS)[number]
      ? string | null
      : string;
    state: 'Queued' | 'Sending' | 'Rejected';
    attemptCount: number;
    rejectionReason: string | null;
    rejectedAt?: Date | null;
    createdAt: Date;
  } & Extract<PendingOperationValuePayload, { kind: Kind }>;
}[PendingOperationValueKind];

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
