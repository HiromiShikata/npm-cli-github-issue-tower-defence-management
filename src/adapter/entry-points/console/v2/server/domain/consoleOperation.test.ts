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

describe('consoleOperationCreate', () => {
  it('rejects empty identifiers before creating an operation', () => {
    const cases = [
      {
        input: { operationId: '', kind: 'Status' as const, projectItemId: '' },
        expected: { kind: 'emptyOperationId' },
      },
      {
        input: {
          operationId: '  ',
          kind: 'Status' as const,
          projectItemId: 'item',
        },
        expected: { kind: 'emptyOperationId' },
      },
      {
        input: {
          operationId: 'operation',
          kind: 'Status' as const,
          projectItemId: ' ',
        },
        expected: { kind: 'emptyProjectItemId' },
      },
      {
        input: {
          operationId: 'operation',
          kind: 'Status' as const,
          projectItemId: 'item',
        },
        expected: {
          kind: 'created',
          operation: {
            operationId: 'operation',
            kind: 'Status',
            projectItemId: 'item',
          },
        },
      },
    ];

    for (const testCase of cases) {
      expect(consoleOperationCreate(testCase.input)).toEqual(testCase.expected);
    }
  });
});

describe('consoleOperationKindParse', () => {
  it('parses exactly the enumerated operation kinds', () => {
    const cases = [
      ...consoleOperationKinds.map((operationKind) => ({
        value: operationKind,
        expected: { kind: 'parsed', operationKind },
      })),
      { value: '', expected: { kind: 'unknownOperationKind' } },
      { value: 'status', expected: { kind: 'unknownOperationKind' } },
      { value: 'Unknown', expected: { kind: 'unknownOperationKind' } },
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
