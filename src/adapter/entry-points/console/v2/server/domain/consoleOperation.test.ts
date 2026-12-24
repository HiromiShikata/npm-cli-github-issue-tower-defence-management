import * as consoleOperationModule from './consoleOperation';
import {
  consoleOperationCreate,
  consoleOperationKindParse,
  consoleOperationKinds,
  consoleOperationLedgerRecord,
  consoleOperationOutcomeDecide,
} from './consoleOperation';
import type {
  ConsoleOperation,
  ConsoleOperationLedger,
  ConsoleOperationOutcome,
} from './consoleOperation';

const canonicalOperationValues = [
  { kind: 'Status', statusName: 'In progress' },
  { kind: 'Story', storyOptionId: 'story-option' },
  { kind: 'DeleteStory', storyOptionId: 'story-option' },
  { kind: 'Review', reviewAction: 'approveAndMerge', commentBody: null },
  { kind: 'Triage', triageAction: 'snooze1Hour', commentBody: 'Later' },
  { kind: 'Comment', commentBody: 'Comment body' },
  { kind: 'Close', closeReason: 'completed' },
  { kind: 'Agent', agentOptionId: 'agent-option' },
  { kind: 'NextActionDate', nextActionDate: null },
  { kind: 'NextActionHour', nextActionHour: 9 },
  {
    kind: 'DependedIssue',
    dependedIssueUrl: 'https://github.com/example/example/issues/1',
    replaceExisting: true,
  },
  { kind: 'InTmuxByHuman' },
  { kind: 'DeleteAllComments' },
] as const;

describe('consoleOperationKinds', () => {
  it('lists the canonical operation kinds in protocol order', () => {
    expect(consoleOperationKinds).toEqual([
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
    ]);
  });
});

describe('consoleOperationKindParse', () => {
  it('parses canonical kinds and rejects unknown names', () => {
    const cases = [
      ...consoleOperationKinds.map((operationKind) => ({
        value: operationKind,
        expected: { kind: 'parsed', operationKind },
      })),
      {
        value: 'DeleteStory',
        expected: { kind: 'parsed', operationKind: 'DeleteStory' },
      },
      { value: '', expected: { kind: 'unknownOperationKind' } },
      { value: 'status', expected: { kind: 'unknownOperationKind' } },
      { value: 'Unknown', expected: { kind: 'unknownOperationKind' } },
      { value: 'DeleteComment', expected: { kind: 'unknownOperationKind' } },
    ];

    for (const testCase of cases) {
      expect(consoleOperationKindParse(testCase.value)).toEqual(
        testCase.expected,
      );
    }
  });
});

describe('consoleOperationValueFieldNames', () => {
  it('lists value fields without the discriminating kind field', () => {
    const expected = {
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

    expect(
      (consoleOperationModule as unknown as Record<string, unknown>)
        .consoleOperationValueFieldNames,
    ).toEqual(expected);
  });
});

describe('consoleOperationCreate', () => {
  it('creates every canonical operation with its value unchanged', () => {
    const cases = canonicalOperationValues.map((value, index) => ({
      input: {
        operationId: `operation-${index}`,
        projectItemId: `item-${index}`,
        value,
      },
      expected: {
        kind: 'created',
        operation: {
          operationId: `operation-${index}`,
          kind: value.kind,
          projectItemId: `item-${index}`,
          value,
        },
      },
    }));

    for (const testCase of cases) {
      expect(consoleOperationCreate(testCase.input as never)).toEqual(
        testCase.expected,
      );
    }
  });

  it('rejects empty required value fields', () => {
    const cases = [
      {
        value: { kind: 'Status', statusName: ' ' },
        expected: { kind: 'emptyValueField', field: 'statusName' },
      },
      {
        value: { kind: 'Story', storyOptionId: '' },
        expected: { kind: 'emptyValueField', field: 'storyOptionId' },
      },
      {
        value: { kind: 'DeleteStory', storyOptionId: '' },
        expected: { kind: 'emptyValueField', field: 'storyOptionId' },
      },
      {
        value: { kind: 'Agent', agentOptionId: '  ' },
        expected: { kind: 'emptyValueField', field: 'agentOptionId' },
      },
      {
        value: {
          kind: 'DependedIssue',
          dependedIssueUrl: '',
          replaceExisting: false,
        },
        expected: { kind: 'emptyValueField', field: 'dependedIssueUrl' },
      },
      {
        value: { kind: 'Comment', commentBody: '\t' },
        expected: { kind: 'emptyValueField', field: 'commentBody' },
      },
    ];

    for (const testCase of cases) {
      expect(
        consoleOperationCreate({
          operationId: 'operation',
          projectItemId: 'item',
          value: testCase.value,
        } as never),
      ).toEqual(testCase.expected);
    }
  });

  it('checks operation and project identifiers before the value', () => {
    const cases = [
      {
        input: {
          operationId: '',
          projectItemId: '',
          value: { kind: 'Status', statusName: '' },
        },
        expected: { kind: 'emptyOperationId' },
      },
      {
        input: {
          operationId: '  ',
          projectItemId: 'item',
          value: { kind: 'Status', statusName: '' },
        },
        expected: { kind: 'emptyOperationId' },
      },
      {
        input: {
          operationId: 'operation',
          projectItemId: ' ',
          value: { kind: 'Status', statusName: '' },
        },
        expected: { kind: 'emptyProjectItemId' },
      },
    ];

    for (const testCase of cases) {
      expect(consoleOperationCreate(testCase.input as never)).toEqual(
        testCase.expected,
      );
    }
  });
});

describe('consoleOperationOutcomeDecide', () => {
  it('maps every availability to its outcome', () => {
    const cases = [
      { availability: 'available' as const, expected: { kind: 'applied' } },
      {
        availability: 'closedElsewhere' as const,
        expected: { kind: 'rejected', reason: 'projectItemClosedElsewhere' },
      },
      {
        availability: 'notFound' as const,
        expected: { kind: 'rejected', reason: 'projectItemNotFound' },
      },
    ];

    for (const testCase of cases) {
      expect(consoleOperationOutcomeDecide(testCase.availability)).toEqual(
        testCase.expected,
      );
    }
  });
});

describe('consoleOperationLedgerRecord', () => {
  const operation: ConsoleOperation = {
    operationId: 'operation-1',
    kind: 'Status',
    projectItemId: 'item-1',
  };
  const appliedOutcome: ConsoleOperationOutcome = { kind: 'applied' };
  const rejectedOutcome: ConsoleOperationOutcome = {
    kind: 'rejected',
    reason: 'projectItemNotFound',
  };

  it('records new operations and preserves ledger immutability', () => {
    const ledger: ConsoleOperationLedger = { entries: [] };
    const result = consoleOperationLedgerRecord(
      ledger,
      operation,
      appliedOutcome,
    );

    expect(result).toEqual({
      kind: 'recorded',
      ledger: { entries: [{ operation, outcome: appliedOutcome }] },
      outcome: appliedOutcome,
    });
    expect(ledger).toEqual({ entries: [] });
  });

  it('returns the stored outcome for an identical operation and detects conflicts', () => {
    const storedEntry = { operation, outcome: rejectedOutcome };
    const ledger: ConsoleOperationLedger = { entries: [storedEntry] };
    const originalLedger = structuredClone(ledger);
    const sameOperation = { ...operation };
    const conflictingKind = { ...operation, kind: 'Comment' as const };
    const conflictingItem = { ...operation, projectItemId: 'item-2' };
    const cases = [
      {
        operation: sameOperation,
        expected: { kind: 'alreadyRecorded', ledger, outcome: rejectedOutcome },
      },
      {
        operation: conflictingKind,
        expected: { kind: 'operationIdConflict', ledger },
      },
      {
        operation: conflictingItem,
        expected: { kind: 'operationIdConflict', ledger },
      },
    ];

    for (const testCase of cases) {
      expect(
        consoleOperationLedgerRecord(
          ledger,
          testCase.operation,
          appliedOutcome,
        ),
      ).toEqual(testCase.expected);
      expect(ledger).toEqual(originalLedger);
    }
  });
});
