import type {
  PendingOperation,
  PendingOperationValue,
} from '../../domain/PendingOperation';

type PendingOperationValueKind = PendingOperationValue['kind'];
type PendingOperationValuePayload = {
  [Kind in PendingOperationValueKind]: {
    kind: Kind;
    value: Omit<Extract<PendingOperationValue, { kind: Kind }>, 'kind'>;
  };
}[PendingOperationValueKind];

export type PendingOperationValueOperation = Pick<
  PendingOperation,
  | 'operationId'
  | 'projectItemId'
  | 'state'
  | 'attemptCount'
  | 'rejectionReason'
  | 'createdAt'
> &
  PendingOperationValuePayload;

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
