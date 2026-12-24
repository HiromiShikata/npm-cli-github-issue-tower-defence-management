import type {
  ConsoleOperation,
  ConsoleOperationLedger,
  ConsoleOperationOutcome,
} from '../domain/consoleOperation';
import type { ConsoleOperationApplier } from './adapter-interface/consoleOperationApplier';
import type { ConsoleOperationLedgerRepository } from './adapter-interface/consoleOperationLedgerRepository';
import type { ConsoleProjectItemSource } from './adapter-interface/consoleProjectItemSource';
import { consoleOperationApply } from './consoleOperationApply';

const operation: ConsoleOperation = {
  operationId: 'operation-1',
  kind: 'Status',
  value: { kind: 'Status', statusName: 'Preparation', commentBody: null },
  projectItemId: 'item-1',
};
const outcome: ConsoleOperationOutcome = { kind: 'applied' };
const rejectedOutcome: ConsoleOperationOutcome = {
  kind: 'rejected',
  reason: 'projectItemNotFound',
};

type OperationFakes = {
  applierCalls: ConsoleOperation[];
  savedLedgers: ConsoleOperationLedger[];
  dependencies: {
    operationApplier: ConsoleOperationApplier;
    operationLedgerRepository: ConsoleOperationLedgerRepository;
    projectItemSource: ConsoleProjectItemSource;
  };
};

const createFakes = (input: {
  ledger?: ConsoleOperationLedger;
  sourceResult?:
    { kind: 'found'; projectItems: [] } | { kind: 'unknownProject' };
  load?: () => Promise<ConsoleOperationLedger>;
  save?: (projectCode: string, ledger: ConsoleOperationLedger) => Promise<void>;
  apply?: (
    projectCode: string,
    operation: ConsoleOperation,
  ) => Promise<ConsoleOperationOutcome>;
  readCurrent?: (
    projectCode: string,
  ) => Promise<
    { kind: 'found'; projectItems: [] } | { kind: 'unknownProject' }
  >;
}): OperationFakes => {
  const applierCalls: ConsoleOperation[] = [];
  const savedLedgers: ConsoleOperationLedger[] = [];
  return {
    applierCalls,
    savedLedgers,
    dependencies: {
      operationApplier: {
        apply: async (projectCode, currentOperation) => {
          applierCalls.push(currentOperation);
          return input.apply
            ? input.apply(projectCode, currentOperation)
            : outcome;
        },
      },
      operationLedgerRepository: {
        load: input.load ?? (async () => input.ledger ?? { entries: [] }),
        save:
          input.save ??
          (async (_projectCode, ledger) => {
            savedLedgers.push(ledger);
          }),
      },
      projectItemSource: {
        readCurrent:
          input.readCurrent ??
          (async () =>
            input.sourceResult ?? { kind: 'found', projectItems: [] }),
      },
    },
  };
};

describe('consoleOperationApply', () => {
  it('applies and records a new operation, including rejected outcomes', async () => {
    const cases = [outcome, rejectedOutcome];
    for (const expectedOutcome of cases) {
      const fakes = createFakes({ apply: async () => expectedOutcome });
      await expect(
        consoleOperationApply(fakes.dependencies)('project', operation),
      ).resolves.toEqual(expectedOutcome);
      expect(fakes.applierCalls).toEqual([operation]);
      expect(fakes.savedLedgers).toEqual([
        { entries: [{ operation, outcome: expectedOutcome }] },
      ]);
    }
  });

  it('replays the stored outcome without applying or saving', async () => {
    const fakes = createFakes({
      ledger: { entries: [{ operation, outcome }] },
    });
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(outcome);
    expect(fakes.applierCalls).toEqual([]);
    expect(fakes.savedLedgers).toEqual([]);
  });

  it('returns operationIdConflict for a conflicting operation without applying or saving', async () => {
    const cases = [
      { ...operation, kind: 'Comment' as const },
      { ...operation, projectItemId: 'item-2' },
    ];
    for (const conflictingOperation of cases) {
      const fakes = createFakes({
        ledger: { entries: [{ operation, outcome }] },
      });
      await expect(
        consoleOperationApply(fakes.dependencies)(
          'project',
          conflictingOperation,
        ),
      ).resolves.toEqual({ kind: 'operationIdConflict' });
      expect(fakes.applierCalls).toEqual([]);
      expect(fakes.savedLedgers).toEqual([]);
    }
  });

  it('returns unknownProject without applying or saving', async () => {
    const fakes = createFakes({ sourceResult: { kind: 'unknownProject' } });
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual({ kind: 'unknownProject' });
    expect(fakes.applierCalls).toEqual([]);
    expect(fakes.savedLedgers).toEqual([]);
  });

  it('replays a stored rejected outcome unchanged', async () => {
    const fakes = createFakes({
      ledger: { entries: [{ operation, outcome: rejectedOutcome }] },
    });
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(rejectedOutcome);
    expect(fakes.applierCalls).toEqual([]);
    expect(fakes.savedLedgers).toEqual([]);
  });

  it('propagates ledger load, source, applier, and ledger save failures', async () => {
    const loadError = new Error('ledger load');
    const sourceError = new Error('source');
    const applyError = new Error('applier');
    const saveError = new Error('ledger save');
    const cases = [
      {
        error: loadError,
        fakes: () =>
          createFakes({
            load: async () => {
              throw loadError;
            },
          }),
      },
      {
        error: sourceError,
        fakes: () =>
          createFakes({
            readCurrent: async () => {
              throw sourceError;
            },
          }),
      },
      {
        error: applyError,
        fakes: () =>
          createFakes({
            apply: async () => {
              throw applyError;
            },
          }),
      },
      {
        error: saveError,
        fakes: () =>
          createFakes({
            save: async () => {
              throw saveError;
            },
          }),
      },
    ];
    for (const testCase of cases) {
      const fakes = testCase.fakes();
      await expect(
        consoleOperationApply(fakes.dependencies)('project', operation),
      ).rejects.toBe(testCase.error);
      expect(fakes.savedLedgers).toEqual([]);
      if (testCase.error === saveError) {
        expect(fakes.applierCalls).toEqual([operation]);
      }
    }
  });
});
