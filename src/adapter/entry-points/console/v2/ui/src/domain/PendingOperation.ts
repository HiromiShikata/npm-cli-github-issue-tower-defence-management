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
  | { field: 'isClosed'; isClosed: boolean }
  | { field: 'dependedIssueUrls'; dependedIssueUrls: string[] }
  | { field: 'none' };

type PendingOperationFields = {
  operationId: string;
  projectItemId: string;
  state: PendingOperationState;
  attemptCount: number;
  rejectionReason: string | null;
  createdAt: Date;
};

export type PendingOperation = PendingOperationFields &
  (
    | { kind: 'Review'; change: { field: 'none' } }
    | {
        kind: 'SetNextActionDate';
        change:
          | { field: 'nextActionDate'; nextActionDate: Date | null }
          | { field: 'nextActionHour'; nextActionHour: number | null };
      }
    | {
        kind: 'SetStory' | 'DeleteStory';
        change: { field: 'storyOptionId'; storyOptionId: string | null };
      }
    | {
        kind: 'SetAgent';
        change: { field: 'agent'; agent: string | null };
      }
    | { kind: 'SetStatus'; change: { field: 'status'; status: string } }
    | {
        kind: 'SetInTmuxByHuman';
        change: { field: 'status'; status: string };
      }
    | { kind: 'Close'; change: { field: 'isClosed'; isClosed: boolean } }
    | {
        kind: 'OkAndAwaitingWorkspace';
        change: { field: 'status'; status: 'Awaiting Workspace' };
      }
    | { kind: 'DeleteAllComments'; change: { field: 'none' } }
    | {
        kind: 'SetDependedIssueUrl';
        change: { field: 'dependedIssueUrls'; dependedIssueUrls: string[] };
      }
    | { kind: PendingOperationKind; change: ProjectItemFieldChange }
  );
