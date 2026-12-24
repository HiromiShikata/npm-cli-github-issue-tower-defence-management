import {
  consoleOperationCreate,
  consoleOperationKindParse,
  consoleOperationKinds,
  consoleOperationLedgerRecord,
  consoleOperationOutcomeDecide,
  consoleOperationValueFieldNames,
} from './consoleOperation';
import type {
  ConsoleOperation,
  ConsoleOperationCreation,
  ConsoleOperationLedger,
  ConsoleOperationOutcome,
  ConsoleOperationValue,
  ConsoleProjectItemAvailability,
  ConsoleOperationKind,
  ConsoleOperationKindParseResult,
} from './consoleOperation';

const canonicalOperationValues: ReadonlyArray<ConsoleOperationValue> = [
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
];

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

    expect(consoleOperationValueFieldNames).toEqual(expected);
  });
});

describe('consoleOperationCreate', () => {
  it('rejects empty identifiers before creating an operation', () => {
    const cases: ReadonlyArray<{
      input: Parameters<typeof consoleOperationCreate>[0];
      expected: ConsoleOperationCreation;
    }> = [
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
      {
        input: {
          operationId: 'operation',
          projectItemId: 'item',
          value: { kind: 'Status', statusName: 'Status value' },
        },
        expected: {
          kind: 'created',
          operation: {
            operationId: 'operation',
            kind: 'Status',
            projectItemId: 'item',
            value: { kind: 'Status', statusName: 'Status value' },
          },
        },
      },
    ];

    for (const testCase of cases) {
      expect(consoleOperationCreate(testCase.input)).toEqual(testCase.expected);
    }
  });

  it('creates every canonical operation with its value unchanged', () => {
    const cases: ReadonlyArray<{
      input: Parameters<typeof consoleOperationCreate>[0];
      expected: ConsoleOperationCreation;
    }> = canonicalOperationValues.map((value, index) => ({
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
      expect(consoleOperationCreate(testCase.input)).toEqual(testCase.expected);
    }
  });

  it('rejects empty required value fields', () => {
    const cases: ReadonlyArray<{
      value: ConsoleOperationValue;
      expected: ConsoleOperationCreation;
    }> = [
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
        }),
      ).toEqual(testCase.expected);
    }
  });
});

describe('consoleOperationKindParse', () => {
  it('parses exactly the enumerated operation kinds', () => {
    const parsedExpected = (
      operationKind: ConsoleOperationKind,
    ): ConsoleOperationKindParseResult => ({
      kind: 'parsed',
      operationKind,
    });
    const unknownExpected: ConsoleOperationKindParseResult = {
      kind: 'unknownOperationKind',
    };
    const cases: ReadonlyArray<{
      value: string;
      expected: ConsoleOperationKindParseResult;
    }> = [
      ...consoleOperationKinds.map((operationKind) => ({
        value: operationKind,
        expected: parsedExpected(operationKind),
      })),
      {
        value: 'DeleteStory',
        expected: parsedExpected('DeleteStory'),
      },
      { value: '', expected: unknownExpected },
      { value: 'status', expected: unknownExpected },
      { value: 'Unknown', expected: unknownExpected },
      { value: 'DeleteComment', expected: unknownExpected },
    ];

    for (const testCase of cases) {
      expect(consoleOperationKindParse(testCase.value)).toEqual(
        testCase.expected,
      );
    }
  });
});

describe('consoleOperationOutcomeDecide', () => {
  it('maps every availability to its outcome', () => {
    const cases: ReadonlyArray<{
      availability: ConsoleProjectItemAvailability;
      expected: ConsoleOperationOutcome;
    }> = [
      { availability: 'available', expected: { kind: 'applied' } },
      {
        availability: 'closedElsewhere',
        expected: { kind: 'rejected', reason: 'projectItemClosedElsewhere' },
      },
      {
        availability: 'notFound',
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
    const conflictingKind: ConsoleOperation = { ...operation, kind: 'Comment' };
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
