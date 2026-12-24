export const PENDING_OPERATION_KINDS = [
  'Review',
  'SetNextActionDate',
  'SetStory',
  'SetAgent',
  'SetStatus',
  'SetInTmuxByHuman',
  'Close',
  'OkAndAwaitingWorkspace',
  'DeleteAllComments',
  'DeleteStory',
  'SetDependedIssueUrl',
] as const;

export type PendingOperationKind = (typeof PENDING_OPERATION_KINDS)[number];
export const PENDING_OPERATION_STATES = [
  'Queued',
  'Sending',
  'Rejected',
] as const;
export type PendingOperationState = (typeof PENDING_OPERATION_STATES)[number];

export type ProjectItemFieldChange =
  | { field: 'status'; status: string }
  | { field: 'storyOptionId'; storyOptionId: string | null }
  | { field: 'agent'; agent: string | null }
  | { field: 'nextActionDate'; nextActionDate: Date | null }
  | { field: 'nextActionHour'; nextActionHour: number | null }
  | { field: 'isClosed'; isClosed: boolean };

export type PendingOperation = {
  operationId: string;
  kind: PendingOperationKind;
  projectItemId: string;
  change: ProjectItemFieldChange;
  state: PendingOperationState;
  attemptCount: number;
  rejectionReason: string | null;
  createdAt: Date;
};
