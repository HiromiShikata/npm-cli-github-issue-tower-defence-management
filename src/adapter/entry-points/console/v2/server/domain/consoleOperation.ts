export const consoleOperationKinds: readonly [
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
] = [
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
];

export type ConsoleOperationKind = (typeof consoleOperationKinds)[number];

export type ConsoleOperationValue =
  | { kind: 'Status'; statusName: string; commentBody: string | null }
  | { kind: 'Story'; storyOptionId: string }
  | { kind: 'DeleteStory'; storyOptionId: string }
  | { kind: 'Agent'; agentOptionId: string }
  | { kind: 'NextActionDate'; nextActionDate: string | null }
  | { kind: 'NextActionHour'; nextActionHour: number | null }
  | {
      kind: 'DependedIssue';
      dependedIssueUrl: string;
      replaceExisting: boolean;
    }
  | { kind: 'InTmuxByHuman' }
  | { kind: 'Close'; closeReason: 'completed' | 'notPlanned' }
  | {
      kind: 'Review';
      reviewAction: 'approveAndMerge' | 'requestChanges';
      commentBody: string | null;
    }
  | {
      kind: 'Triage';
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
    }
  | { kind: 'Comment'; commentBody: string }
  | { kind: 'DeleteAllComments' }
  | { kind: 'IssueRename'; newTitle: string }
  | { kind: 'IssueBodyUpdate'; body: string }
  | { kind: 'IssueCommentBodyUpdate'; commentId: string; body: string }
  | {
      kind: 'ReviewComment';
      path: string;
      line: number;
      side: 'LEFT' | 'RIGHT';
      body: string;
    }
  | { kind: 'AttachmentUpload'; fileName: string; contentBase64: string }
  | { kind: 'StoryAdd'; storyName: string; color: string }
  | { kind: 'StoryRename'; storyOptionId: string; newName: string }
  | { kind: 'StoryColor'; storyOptionId: string; newColor: string }
  | { kind: 'StoryDescription'; storyOptionId: string; description: string }
  | {
      kind: 'StoryReorder';
      storyOptionId: string;
      direction: 'up' | 'down';
      targetStoryOptionId: string | null;
    }
  | { kind: 'StorySortByColor' }
  | {
      kind: 'CreateIssue';
      nameWithOwner: string;
      title: string;
      body: string;
      storyName: string | null;
      agentOptionId: string | null;
      referenceUrl: string | null;
    }
  | {
      kind: 'CreateWorkflowIssue';
      nameWithOwner: string;
      title: string;
      body: string;
    }
  | { kind: 'CreateTaskStatus'; nameWithOwner: string; title: string }
  | { kind: 'Timer'; durationSeconds: number | null }
  | {
      kind: 'TimerSettings';
      timerMode: boolean;
      projectMinutes: Record<string, number>;
    }
  | {
      kind: 'ProjectMaximumPreparingIssues';
      maximumPreparingIssuesCount: number;
    };

export const consoleOperationValueFieldNames: Record<
  ConsoleOperationKind,
  readonly string[]
> = {
  Status: ['statusName', 'commentBody'],
  Story: ['storyOptionId'],
  DeleteStory: ['storyOptionId'],
  Agent: ['agentOptionId'],
  NextActionDate: ['nextActionDate'],
  NextActionHour: ['nextActionHour'],
  DependedIssue: ['dependedIssueUrl', 'replaceExisting'],
  InTmuxByHuman: [],
  Close: ['closeReason'],
  Review: ['reviewAction', 'commentBody'],
  Triage: ['triageAction', 'commentBody'],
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
};

export type ConsoleOperation = {
  operationId: string;
  kind: ConsoleOperationKind;
  projectItemId: string;
  value?: ConsoleOperationValue;
};

export type ConsoleOperationRejectionReason =
  'projectItemClosedElsewhere' | 'projectItemNotFound';

export type ConsoleOperationOutcome =
  | { kind: 'applied' }
  | { kind: 'rejected'; reason: ConsoleOperationRejectionReason };

export type ConsoleProjectItemAvailability =
  'available' | 'closedElsewhere' | 'notFound';

export type ConsoleOperationCreation =
  | { kind: 'created'; operation: ConsoleOperation }
  | { kind: 'emptyOperationId' }
  | { kind: 'emptyProjectItemId' }
  | { kind: 'emptyValueField'; field: string };

export const consoleOperationCreate = (input: {
  operationId: string;
  projectItemId: string;
  value: ConsoleOperationValue;
}): ConsoleOperationCreation => {
  if (input.operationId.trim() === '') {
    return { kind: 'emptyOperationId' };
  }
  if (input.projectItemId.trim() === '') {
    return { kind: 'emptyProjectItemId' };
  }
  const requiredValueField = (() => {
    switch (input.value.kind) {
      case 'Status':
        return { field: 'statusName', value: input.value.statusName };
      case 'Story':
      case 'DeleteStory':
        return { field: 'storyOptionId', value: input.value.storyOptionId };
      case 'Agent':
        return { field: 'agentOptionId', value: input.value.agentOptionId };
      case 'DependedIssue':
        if (input.value.replaceExisting) {
          return null;
        }
        return {
          field: 'dependedIssueUrl',
          value: input.value.dependedIssueUrl,
        };
      case 'Comment':
        return { field: 'commentBody', value: input.value.commentBody };
      case 'IssueRename':
        return { field: 'newTitle', value: input.value.newTitle };
      case 'IssueCommentBodyUpdate':
        return { field: 'commentId', value: input.value.commentId };
      case 'ReviewComment':
        return { field: 'path', value: input.value.path };
      case 'AttachmentUpload':
        return { field: 'fileName', value: input.value.fileName };
      case 'StoryAdd':
        return { field: 'storyName', value: input.value.storyName };
      case 'StoryRename':
        return { field: 'newName', value: input.value.newName };
      case 'StoryColor':
      case 'StoryDescription':
      case 'StoryReorder':
        return { field: 'storyOptionId', value: input.value.storyOptionId };
      case 'CreateIssue':
        if (input.value.nameWithOwner.trim() === '') {
          return { field: 'nameWithOwner', value: input.value.nameWithOwner };
        }
        return { field: 'title', value: input.value.title };
      case 'CreateWorkflowIssue':
        if (input.value.nameWithOwner.trim() === '') {
          return { field: 'nameWithOwner', value: input.value.nameWithOwner };
        }
        return { field: 'title', value: input.value.title };
      case 'CreateTaskStatus':
        if (input.value.nameWithOwner.trim() === '') {
          return { field: 'nameWithOwner', value: input.value.nameWithOwner };
        }
        return { field: 'title', value: input.value.title };
      default:
        return null;
    }
  })();
  if (requiredValueField !== null && requiredValueField.value.trim() === '') {
    return { kind: 'emptyValueField', field: requiredValueField.field };
  }
  return {
    kind: 'created',
    operation: {
      operationId: input.operationId,
      kind: input.value.kind,
      projectItemId: input.projectItemId,
      value: input.value,
    },
  };
};

export type ConsoleOperationKindParseResult =
  | { kind: 'parsed'; operationKind: ConsoleOperationKind }
  | {
      kind: 'ambiguousOperationKind';
      candidates: ['NextActionDate', 'NextActionHour'];
    }
  | { kind: 'unknownOperationKind' };

export const consoleOperationKindParse = (
  value: string,
): ConsoleOperationKindParseResult => {
  switch (value) {
    case 'Status':
    case 'Story':
    case 'DeleteStory':
    case 'Agent':
    case 'NextActionDate':
    case 'NextActionHour':
    case 'DependedIssue':
    case 'InTmuxByHuman':
    case 'Close':
    case 'Review':
    case 'Triage':
    case 'Comment':
    case 'DeleteAllComments':
    case 'IssueRename':
    case 'IssueBodyUpdate':
    case 'IssueCommentBodyUpdate':
    case 'ReviewComment':
    case 'AttachmentUpload':
    case 'StoryAdd':
    case 'StoryRename':
    case 'StoryColor':
    case 'StoryDescription':
    case 'StoryReorder':
    case 'StorySortByColor':
    case 'CreateIssue':
    case 'CreateWorkflowIssue':
    case 'CreateTaskStatus':
    case 'Timer':
    case 'TimerSettings':
    case 'ProjectMaximumPreparingIssues':
      return { kind: 'parsed', operationKind: value };
    case 'SetStatus':
    case 'OkAndAwaitingWorkspace':
      return { kind: 'parsed', operationKind: 'Status' };
    case 'SetStory':
      return { kind: 'parsed', operationKind: 'Story' };
    case 'SetAgent':
      return { kind: 'parsed', operationKind: 'Agent' };
    case 'SetNextActionDate':
      return {
        kind: 'ambiguousOperationKind',
        candidates: ['NextActionDate', 'NextActionHour'],
      };
    case 'SetInTmuxByHuman':
      return { kind: 'parsed', operationKind: 'InTmuxByHuman' };
    case 'SetDependedIssueUrl':
      return { kind: 'parsed', operationKind: 'DependedIssue' };
    case 'DeleteComment':
      return { kind: 'parsed', operationKind: 'DeleteAllComments' };
    default:
      return { kind: 'unknownOperationKind' };
  }
};

export const consoleOperationOutcomeDecide = (
  availability: ConsoleProjectItemAvailability,
): ConsoleOperationOutcome => {
  switch (availability) {
    case 'available':
      return { kind: 'applied' };
    case 'closedElsewhere':
      return { kind: 'rejected', reason: 'projectItemClosedElsewhere' };
    case 'notFound':
      return { kind: 'rejected', reason: 'projectItemNotFound' };
  }
};

export type ConsoleOperationLedgerEntry = {
  operation: ConsoleOperation;
  outcome: ConsoleOperationOutcome;
};

export type ConsoleOperationLedger = {
  entries: ConsoleOperationLedgerEntry[];
};

export type ConsoleOperationLedgerRecordResult =
  | {
      kind: 'recorded';
      ledger: ConsoleOperationLedger;
      outcome: ConsoleOperationOutcome;
    }
  | {
      kind: 'alreadyRecorded';
      ledger: ConsoleOperationLedger;
      outcome: ConsoleOperationOutcome;
    }
  | { kind: 'operationIdConflict'; ledger: ConsoleOperationLedger };

export const consoleOperationLedgerRecord = (
  ledger: ConsoleOperationLedger,
  operation: ConsoleOperation,
  outcome: ConsoleOperationOutcome,
): ConsoleOperationLedgerRecordResult => {
  const existingEntry = ledger.entries.find(
    (entry) => entry.operation.operationId === operation.operationId,
  );
  if (existingEntry === undefined) {
    return {
      kind: 'recorded',
      ledger: { entries: [...ledger.entries, { operation, outcome }] },
      outcome,
    };
  }
  if (
    existingEntry.operation.kind === operation.kind &&
    existingEntry.operation.projectItemId === operation.projectItemId
  ) {
    return {
      kind: 'alreadyRecorded',
      ledger,
      outcome: existingEntry.outcome,
    };
  }
  return { kind: 'operationIdConflict', ledger };
};
