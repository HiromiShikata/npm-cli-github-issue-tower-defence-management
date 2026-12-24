export const consoleOperationKinds: readonly [
  'Status',
  'Story',
  'DeleteStory',
  'Review',
  'Triage',
  'Comment',
  'Close',
  'Agent',
  'NextActionDate',
  'NextActionHour',
  'DependedIssue',
  'InTmuxByHuman',
  'DeleteAllComments',
] = [
  'Status',
  'Story',
  'DeleteStory',
  'Review',
  'Triage',
  'Comment',
  'Close',
  'Agent',
  'NextActionDate',
  'NextActionHour',
  'DependedIssue',
  'InTmuxByHuman',
  'DeleteAllComments',
];

export type ConsoleOperationKind = (typeof consoleOperationKinds)[number];

export type ConsoleOperationValue =
  | { kind: 'Status'; statusName: string }
  | { kind: 'Story'; storyOptionId: string }
  | { kind: 'DeleteStory'; storyOptionId: string }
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
  | { kind: 'Close'; closeReason: 'completed' | 'notPlanned' }
  | { kind: 'Agent'; agentOptionId: string }
  | { kind: 'NextActionDate'; nextActionDate: string | null }
  | { kind: 'NextActionHour'; nextActionHour: number | null }
  | {
      kind: 'DependedIssue';
      dependedIssueUrl: string;
      replaceExisting: boolean;
    }
  | { kind: 'InTmuxByHuman' }
  | { kind: 'DeleteAllComments' };

export const consoleOperationValueFieldNames: Record<
  ConsoleOperationKind,
  readonly string[]
> = {
  Status: ['statusName'],
  Story: ['storyOptionId'],
  DeleteStory: ['storyOptionId'],
  Agent: ['agentOptionId'],
  NextActionDate: ['nextActionDate'],
  NextActionHour: ['nextActionHour'],
  DependedIssue: ['dependedIssueUrl', 'replaceExisting'],
  InTmuxByHuman: [],
  Review: ['reviewAction', 'commentBody'],
  Triage: ['triageAction', 'commentBody'],
  Comment: ['commentBody'],
  Close: ['closeReason'],
  DeleteAllComments: [],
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
        return { field: 'storyOptionId', value: input.value.storyOptionId };
      case 'DeleteStory':
        return { field: 'storyOptionId', value: input.value.storyOptionId };
      case 'Agent':
        return { field: 'agentOptionId', value: input.value.agentOptionId };
      case 'DependedIssue':
        return {
          field: 'dependedIssueUrl',
          value: input.value.dependedIssueUrl,
        };
      case 'Comment':
        return { field: 'commentBody', value: input.value.commentBody };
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
  | { kind: 'unknownOperationKind' };

export const consoleOperationKindParse = (
  value: string,
): ConsoleOperationKindParseResult => {
  switch (value) {
    case 'Status':
    case 'Story':
    case 'DeleteStory':
    case 'Review':
    case 'Triage':
    case 'Comment':
    case 'Close':
    case 'Agent':
    case 'NextActionDate':
    case 'NextActionHour':
    case 'DependedIssue':
    case 'InTmuxByHuman':
    case 'DeleteAllComments':
      return { kind: 'parsed', operationKind: value };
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
