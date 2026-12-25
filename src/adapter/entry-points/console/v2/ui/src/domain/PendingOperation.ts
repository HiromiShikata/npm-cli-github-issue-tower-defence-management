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

export type PendingOperationKind =
  | (typeof PENDING_OPERATION_KINDS)[number]
  | (typeof PENDING_OPERATION_VALUE_KINDS)[number];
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

const pendingOperationValueKinds = [
  'Status',
  'Story',
  'DeleteStory',
  'Agent',
  'NextActionDate',
  'NextActionHour',
  'DependedIssue',
  'InTmuxByHuman',
  'Close',
  'Review',
  'Triage',
  'Comment',
  'DeleteAllComments',
  'IssueRename',
  'IssueBodyUpdate',
  'IssueCommentBodyUpdate',
  'ReviewComment',
  'AttachmentUpload',
  'StoryAdd',
  'StoryRename',
  'StoryColor',
  'StoryDescription',
  'StoryReorder',
  'StorySortByColor',
  'CreateIssue',
  'CreateWorkflowIssue',
  'CreateTaskStatus',
  'Timer',
  'TimerSettings',
  'ProjectMaximumPreparingIssues',
  'ClientDiagnosticsBatch',
] as const;
export const PENDING_OPERATION_VALUE_KINDS: readonly Exclude<
  (typeof pendingOperationValueKinds)[number],
  'ClientDiagnosticsBatch'
>[] = pendingOperationValueKinds as unknown as readonly Exclude<
  (typeof pendingOperationValueKinds)[number],
  'ClientDiagnosticsBatch'
>[];

export const PROJECT_TARGETED_PENDING_OPERATION_KINDS = [
  'DeleteStory',
  'StoryAdd',
  'StoryRename',
  'StoryColor',
  'StoryDescription',
  'StoryReorder',
  'StorySortByColor',
  'CreateIssue',
  'CreateWorkflowIssue',
  'CreateTaskStatus',
  'Timer',
  'TimerSettings',
  'ProjectMaximumPreparingIssues',
] as const;

export const PENDING_OPERATION_VALUE_FIELD_NAMES = {
  Status: ['statusName', 'commentBody'],
  Story: ['storyOptionId'],
  DeleteStory: ['storyOptionId'],
  Agent: ['agentOptionId'],
  NextActionDate: ['nextActionDate'],
  NextActionHour: ['nextActionHour'],
  DependedIssue: ['dependedIssueUrls', 'replaceExisting'],
  InTmuxByHuman: [],
  Close: ['isClosed', 'closeReason'],
  Review: ['reviewAction', 'commentBody'],
  Triage: ['triageAction', 'commentBody', 'issueCommentBody'],
  Comment: ['commentBody'],
  DeleteAllComments: [],
  IssueRename: ['newTitle'],
  IssueBodyUpdate: ['body'],
  IssueCommentBodyUpdate: ['commentId', 'body'],
  ReviewComment: ['path', 'line', 'side', 'body'],
  AttachmentUpload: ['fileName', 'contentBase64'],
  StoryAdd: ['storyName', 'color'],
  StoryRename: ['storyOptionId', 'newName'],
  StoryColor: ['storyOptionId', 'newColor'],
  StoryDescription: ['storyOptionId', 'description'],
  StoryReorder: ['storyOptionId', 'direction', 'targetStoryOptionId'],
  StorySortByColor: [],
  CreateIssue: [
    'nameWithOwner',
    'title',
    'body',
    'storyName',
    'agentOptionId',
    'referenceUrl',
  ],
  CreateWorkflowIssue: ['nameWithOwner', 'title', 'body'],
  CreateTaskStatus: ['nameWithOwner', 'title'],
  Timer: ['durationSeconds'],
  TimerSettings: ['timerMode', 'projectMinutes'],
  ProjectMaximumPreparingIssues: ['maximumPreparingIssuesCount'],
  ClientDiagnosticsBatch: ['events'],
} as const satisfies Record<
  (typeof PENDING_OPERATION_VALUE_KINDS)[number],
  readonly string[]
> &
  Record<'ClientDiagnosticsBatch', readonly string[]>;

type PendingOperationValueShapeMap = {
  Status: { statusName: string; commentBody: string | null };
  Story: { storyOptionId: string | null };
  DeleteStory: { storyOptionId: string };
  Agent: { agentOptionId: string };
  NextActionDate: { nextActionDate: string | null };
  NextActionHour: { nextActionHour: number | null };
  DependedIssue: { dependedIssueUrls: string[]; replaceExisting: boolean };
  InTmuxByHuman: Record<never, never>;
  Close:
    | { isClosed: false }
    | { isClosed: true; closeReason?: 'completed' | 'notPlanned' };
  Review: {
    reviewAction: 'approveAndMerge' | 'requestChanges';
    commentBody: string | null;
  };
  Triage: {
    triageAction:
      | 'unnecessary'
      | 'snooze1Hour'
      | 'snooze3Hours'
      | 'snooze6Hours'
      | 'snooze1Day'
      | 'snooze2Days'
      | 'snooze3Days'
      | 'snooze5Days'
      | 'snooze1Week'
      | 'snooze1Month';
    commentBody: string | null;
    issueCommentBody?: string | null;
  };
  Comment: { commentBody: string };
  DeleteAllComments: Record<never, never>;
  IssueRename: { newTitle: string };
  IssueBodyUpdate: { body: string };
  IssueCommentBodyUpdate: { commentId: string; body: string };
  ReviewComment: {
    path: string;
    line: number;
    side: 'LEFT' | 'RIGHT';
    body: string;
  };
  AttachmentUpload: { fileName: string; contentBase64: string };
  StoryAdd: { storyName: string; color: string };
  StoryRename: { storyOptionId: string; newName: string };
  StoryColor: { storyOptionId: string; newColor: string };
  StoryDescription: { storyOptionId: string; description: string };
  StoryReorder: {
    storyOptionId: string;
    direction: 'up' | 'down';
    targetStoryOptionId: string | null;
  };
  StorySortByColor: Record<never, never>;
  CreateIssue: {
    nameWithOwner: string;
    title: string;
    body: string;
    storyName: string | null;
    agentOptionId: string | null;
    referenceUrl: string | null;
  };
  CreateWorkflowIssue: { nameWithOwner: string; title: string; body: string };
  CreateTaskStatus: { nameWithOwner: string; title: string };
  Timer: { durationSeconds: number | null };
  TimerSettings: { timerMode: boolean; projectMinutes: Record<string, number> };
  ProjectMaximumPreparingIssues: { maximumPreparingIssuesCount: number };
  ClientDiagnosticsBatch: {
    events: Array<{
      type:
        | 'submit_persisted'
        | 'persist_threw'
        | 'submit_held_offline'
        | 'submit_removed'
        | 'submit_marked_failed'
        | 'submit_auto_retried'
        | 'submit_resend_failed'
        | 'mount_snapshot'
        | 'queue_load_failed'
        | 'connectivity_changed'
        | 'media_shown';
      at: string;
      pageLoadId: string;
      bundleVersion: string;
    }>;
  };
};

export type PendingOperationValue = {
  [Kind in keyof PendingOperationValueShapeMap]: {
    kind: Kind;
  } & PendingOperationValueShapeMap[Kind];
}[keyof PendingOperationValueShapeMap];

type PendingOperationFields = {
  operationId: string;
  projectItemId: string;
  state: PendingOperationState;
  attemptCount: number;
  rejectionReason: string | null;
  createdAt: Date;
};

type ProjectPendingOperationFields = Omit<
  PendingOperationFields,
  'projectItemId'
> & {
  projectItemId: null;
};

export type PendingOperation = PendingOperationFields &
  (
    | { kind: 'Review'; change: { field: 'none' }; value?: never }
    | {
        kind: 'SetNextActionDate';
        change:
          | { field: 'nextActionDate'; nextActionDate: Date | null }
          | { field: 'nextActionHour'; nextActionHour: number | null };
        value?: never;
      }
    | {
        kind: 'SetStory' | 'DeleteStory';
        change: { field: 'storyOptionId'; storyOptionId: string | null };
        value?: never;
      }
    | {
        kind: 'SetAgent';
        change: { field: 'agent'; agent: string | null };
        value?: never;
      }
    | {
        kind: 'SetStatus';
        change: { field: 'status'; status: string };
        value?: never;
      }
    | {
        kind: 'SetInTmuxByHuman';
        change: { field: 'status'; status: string };
        value?: never;
      }
    | {
        kind: 'Close';
        change: { field: 'isClosed'; isClosed: boolean };
        value?: never;
      }
    | {
        kind: 'OkAndAwaitingWorkspace';
        change: { field: 'status'; status: 'Awaiting Workspace' };
        value?: never;
      }
    | { kind: 'DeleteAllComments'; change: { field: 'none' }; value?: never }
    | {
        kind: 'SetDependedIssueUrl';
        change: { field: 'dependedIssueUrls'; dependedIssueUrls: string[] };
        value?: never;
      }
    | {
        kind: PendingOperationKind;
        change: ProjectItemFieldChange;
        value?: never;
      }
    | {
        [Kind in keyof PendingOperationValueShapeMap]: {
          kind: Kind;
          value: Omit<Extract<PendingOperationValue, { kind: Kind }>, 'kind'>;
          change?: never;
        };
      }[keyof PendingOperationValueShapeMap]
    | {
        kind: PendingOperationKind;
        value: Omit<PendingOperationValue, 'kind'>;
        change?: never;
      }
  );

export type ProjectPendingOperation = ProjectPendingOperationFields &
  {
    [Kind in (typeof PROJECT_TARGETED_PENDING_OPERATION_KINDS)[number]]: {
      kind: Kind;
      value: Omit<Extract<PendingOperationValue, { kind: Kind }>, 'kind'>;
    };
  }[(typeof PROJECT_TARGETED_PENDING_OPERATION_KINDS)[number]];

export type ProjectOrItemPendingOperation =
  PendingOperation | ProjectPendingOperation;
