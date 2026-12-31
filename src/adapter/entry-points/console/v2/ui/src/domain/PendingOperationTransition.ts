import type {
  PendingOperationState,
  ProjectOrItemPendingOperation,
} from './PendingOperation';

export type PendingOperationEvent =
  | { type: 'Send' }
  | { type: 'ServerApplied' }
  | { type: 'ServerUnreached' }
  | { type: 'ServerRejected'; reason: string; at?: Date }
  | { type: 'Resend' }
  | { type: 'Cancel' };

export type PendingOperationTransitionResult =
  | { outcome: 'Transitioned'; operation: ProjectOrItemPendingOperation }
  | { outcome: 'Removed'; operationId: string }
  | {
      outcome: 'Refused';
      from: PendingOperationState;
      event: PendingOperationEvent['type'];
    };

export const transitionPendingOperation = (
  operation: ProjectOrItemPendingOperation,
  event: PendingOperationEvent,
): PendingOperationTransitionResult => {
  if (operation.state === 'Queued' && event.type === 'Send') {
    return {
      outcome: 'Transitioned',
      operation: {
        ...operation,
        state: 'Sending',
        attemptCount: operation.attemptCount + 1,
      },
    };
  }
  if (operation.state === 'Sending' && event.type === 'ServerApplied') {
    return { outcome: 'Removed', operationId: operation.operationId };
  }
  if (operation.state === 'Sending' && event.type === 'ServerUnreached') {
    return {
      outcome: 'Transitioned',
      operation: { ...operation, state: 'Queued' },
    };
  }
  if (operation.state === 'Sending' && event.type === 'ServerRejected') {
    return {
      outcome: 'Transitioned',
      operation: {
        ...operation,
        state: 'Rejected',
        rejectionReason: event.reason,
        ...(event.at !== undefined || 'rejectedAt' in operation
          ? { rejectedAt: event.at ?? null }
          : {}),
      },
    };
  }
  if (operation.state === 'Rejected' && event.type === 'Resend') {
    return {
      outcome: 'Transitioned',
      operation: {
        ...operation,
        state: 'Queued',
        rejectionReason: null,
        ...('rejectedAt' in operation ? { rejectedAt: null } : {}),
      },
    };
  }
  if (operation.state === 'Rejected' && event.type === 'Cancel') {
    return { outcome: 'Removed', operationId: operation.operationId };
  }
  return { outcome: 'Refused', from: operation.state, event: event.type };
};
