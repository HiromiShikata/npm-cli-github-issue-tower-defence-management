export const PENDING_OPERATION_STATES = [
  'Queued',
  'Sending',
  'Rejected',
] as const;
export type PendingOperationState = (typeof PENDING_OPERATION_STATES)[number];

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
export const PENDING_OPERATION_VALUE_KINDS: readonly (typeof pendingOperationValueKinds)[number][] =
  pendingOperationValueKinds;
export type PendingOperationKind = (typeof pendingOperationValueKinds)[number];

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
  Review: ['reviewAction', 'commentBody', 'displayedHeadSha'],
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
  CreateTaskStatus: [
    'nameWithOwner',
    'title',
    'commentBody',
    'itemUrl',
    'itemTitle',
  ],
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
    displayedHeadSha?: string;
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
  CreateTaskStatus: {
    nameWithOwner: string;
    title: string;
    commentBody?: string;
    itemUrl?: string;
    itemTitle?: string;
  };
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
  rejectedAt?: Date | null;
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
    | {
        [Kind in keyof PendingOperationValueShapeMap]: {
          kind: Kind;
          value: Omit<Extract<PendingOperationValue, { kind: Kind }>, 'kind'>;
        };
      }[keyof PendingOperationValueShapeMap]
    | {
        kind: PendingOperationKind;
        value: Omit<PendingOperationValue, 'kind'>;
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
