export const consoleOperationKinds: readonly [
  'Status',
  'Story',
  'Review',
  'Triage',
  'Comment',
  'Close',
  'Agent',
  'NextActionDate',
  'NextActionHour',
  'DependedIssue',
  'InTmuxByHuman',
  'DeleteComment',
] = [
  'Status',
  'Story',
  'Review',
  'Triage',
  'Comment',
  'Close',
  'Agent',
  'NextActionDate',
  'NextActionHour',
  'DependedIssue',
  'InTmuxByHuman',
  'DeleteComment',
];

export type ConsoleOperationKind = (typeof consoleOperationKinds)[number];

export type ConsoleOperation = {
  operationId: string;
  kind: ConsoleOperationKind;
  projectItemId: string;
};

export type ConsoleOperationRejectionReason =
  | 'projectItemClosedElsewhere'
  | 'projectItemNotFound';

export type ConsoleOperationOutcome =
  | { kind: 'applied' }
  | { kind: 'rejected'; reason: ConsoleOperationRejectionReason };

export type ConsoleProjectItemAvailability =
  | 'available'
  | 'closedElsewhere'
  | 'notFound';

export type ConsoleOperationCreation =
  | { kind: 'created'; operation: ConsoleOperation }
  | { kind: 'emptyOperationId' }
  | { kind: 'emptyProjectItemId' };

export const consoleOperationCreate = (input: {
  operationId: string;
  kind: ConsoleOperationKind;
  projectItemId: string;
}): ConsoleOperationCreation => {
  if (input.operationId.trim() === '') {
    return { kind: 'emptyOperationId' };
  }
  if (input.projectItemId.trim() === '') {
    return { kind: 'emptyProjectItemId' };
  }
  return { kind: 'created', operation: input };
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
    case 'Review':
    case 'Triage':
    case 'Comment':
    case 'Close':
    case 'Agent':
    case 'NextActionDate':
    case 'NextActionHour':
    case 'DependedIssue':
    case 'InTmuxByHuman':
    case 'DeleteComment':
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
