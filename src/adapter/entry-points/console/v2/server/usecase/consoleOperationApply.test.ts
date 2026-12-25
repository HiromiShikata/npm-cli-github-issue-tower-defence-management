import type {
  ConsoleOperation,
  ConsoleOperationLedger,
  ConsoleOperationOutcome,
  ConsoleOperationKindName,
} from '../domain/consoleOperation';
import type { ConsoleOperationApplier } from './adapter-interface/consoleOperationApplier';
import type { ConsoleOperationLedgerRepository } from './adapter-interface/consoleOperationLedgerRepository';
import type {
  ConsoleProjectItemSource,
  ConsoleProjectItemSourceResult,
} from './adapter-interface/consoleProjectItemSource';
import type { ConsoleChangeLog } from '../domain/consoleChangeLog';
import type { ConsoleProjectItem } from '../domain/consoleProjectItem';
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
    changeLogRepository: {
      load: (projectCode: string) => Promise<ConsoleChangeLog | undefined>;
      save: (log: ConsoleChangeLog) => Promise<void>;
    };
  };
  savedChangeLogs: ConsoleChangeLog[];
  events: string[];
};

const createFakes = (input: {
  ledger?: ConsoleOperationLedger;
  sourceResult?: ConsoleProjectItemSourceResult;
  load?: () => Promise<ConsoleOperationLedger>;
  save?: (projectCode: string, ledger: ConsoleOperationLedger) => Promise<void>;
  apply?: (
    projectCode: string,
    operation: ConsoleOperation,
  ) => Promise<ConsoleOperationOutcome>;
  readCurrent?: (
    projectCode: string,
  ) => Promise<ConsoleProjectItemSourceResult>;
  loadedChangeLog?: ConsoleChangeLog;
}): OperationFakes => {
  const applierCalls: ConsoleOperation[] = [];
  const savedLedgers: ConsoleOperationLedger[] = [];
  const savedChangeLogs: ConsoleChangeLog[] = [];
  const events: string[] = [];
  return {
    applierCalls,
    savedLedgers,
    dependencies: {
      operationApplier: {
        apply: async (projectCode, currentOperation) => {
          applierCalls.push(currentOperation);
          events.push('apply');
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
            events.push('ledger');
          }),
      },
      projectItemSource: {
        readCurrent: async (projectCode) => {
          events.push('readCurrent');
          return input.readCurrent
            ? input.readCurrent(projectCode)
            : (input.sourceResult ?? { kind: 'found', projectItems: [] });
        },
      },
      changeLogRepository: {
        load: async () => input.loadedChangeLog,
        save: async (log) => {
          savedChangeLogs.push(log);
          events.push('changeLog');
        },
      },
    },
    savedChangeLogs,
    events,
  };
};

const unsupportedKinds: Array<{ kind: ConsoleOperationKindName }> = [
  { kind: 'Status' },
  { kind: 'ClientDiagnosticsBatch' },
];

describe('consoleOperationApply', () => {
  it.each(unsupportedKinds)(
    'passes through unsupportedKind for an unsupported $kind without writing',
    async ({ kind }) => {
      const unsupportedOutcome: ConsoleOperationOutcome = {
        kind: 'unsupportedKind',
        operationKind: kind,
      };
      const apply = jest.fn().mockResolvedValue(unsupportedOutcome);
      const fakes = createFakes({ apply });
      const unsupportedOperation: ConsoleOperation = {
        ...operation,
        kind,
        value: undefined,
      };

      await expect(
        consoleOperationApply(fakes.dependencies)(
          'project',
          unsupportedOperation,
        ),
      ).resolves.toEqual(unsupportedOutcome);
      expect(apply).toHaveBeenCalledWith('project', unsupportedOperation);
      expect(fakes.savedLedgers).toEqual([]);
      expect(fakes.savedChangeLogs).toEqual([]);
    },
  );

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
    const cases: ConsoleOperation[] = [
      { ...operation, kind: 'Comment' },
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

  it('returns retryable without recording anything and retries the same operation', async () => {
    const retryableOutcome: ConsoleOperationOutcome = {
      kind: 'retryable',
      reason: 'githubRequestFailed',
    };

    const fakes = createFakes({
      apply: async () => retryableOutcome,
    });

    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(retryableOutcome);
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(retryableOutcome);
    expect(fakes.applierCalls).toEqual([operation, operation]);
    expect(fakes.savedLedgers).toEqual([]);
    expect(fakes.savedChangeLogs).toEqual([]);
  });

  it('applies concurrent duplicate operations once and records one revision', async () => {
    let releaseApply: () => void = () => undefined;
    const applyGate = new Promise<void>((resolve) => {
      releaseApply = resolve;
    });
    const currentItem: ConsoleProjectItem = {
      projectItemId: 'item-1',
      kind: 'Issue',
      number: 1,
      title: 'Current item',
      status: 'Preparation',
      storyOptionId: null,
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: '2026-12-25T00:00:00.000Z',
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    };
    const fakes = createFakes({
      apply: async () => {
        await applyGate;
        return outcome;
      },
      readCurrent: async () => ({ kind: 'found', projectItems: [currentItem] }),
      loadedChangeLog: {
        projectCode: 'project',
        retainedEntryLimit: 10,
        latestRevision: 4,
        entries: [],
      },
    });
    const applyOperation = consoleOperationApply(fakes.dependencies);
    const firstCall = applyOperation('project', operation);
    const secondCall = applyOperation('project', operation);
    releaseApply();

    await expect(firstCall).resolves.toEqual(outcome);
    await expect(secondCall).resolves.toEqual(outcome);
    expect(fakes.applierCalls).toEqual([operation]);
    expect(fakes.savedChangeLogs).toEqual([
      {
        projectCode: 'project',
        retainedEntryLimit: 10,
        latestRevision: 5,
        entries: [
          {
            revision: 5,
            change: { kind: 'upsert', projectItem: currentItem },
          },
        ],
      },
    ]);
  });

  it('replays a concurrent retryable duplicate and retries sequentially', async () => {
    const retryableOutcome: ConsoleOperationOutcome = {
      kind: 'retryable',
      reason: 'githubRequestFailed',
    };
    let releaseApply: () => void = () => undefined;
    const applyGate = new Promise<void>((resolve) => {
      releaseApply = resolve;
    });
    let applyCount = 0;
    const fakes = createFakes({
      apply: async () => {
        applyCount += 1;
        if (applyCount === 1) {
          await applyGate;
          return retryableOutcome;
        }
        return outcome;
      },
    });
    const applyOperation = consoleOperationApply(fakes.dependencies);
    const firstCall = applyOperation('project', operation);
    const secondCall = applyOperation('project', operation);
    releaseApply();

    await expect(firstCall).resolves.toEqual(retryableOutcome);
    await expect(secondCall).resolves.toEqual(retryableOutcome);
    await expect(applyOperation('project', operation)).resolves.toEqual(
      outcome,
    );
    expect(fakes.applierCalls).toEqual([operation, operation]);
    expect(fakes.savedLedgers).toEqual([{ entries: [{ operation, outcome }] }]);
  });

  it('applies different concurrent operations without serializing them', async () => {
    let releaseApply: () => void = () => undefined;
    const applyGate = new Promise<void>((resolve) => {
      releaseApply = resolve;
    });
    const startedApplyCount = { value: 0 };
    const fakes = createFakes({
      apply: async () => {
        startedApplyCount.value += 1;
        if (startedApplyCount.value === 2) releaseApply();
        await applyGate;
        return outcome;
      },
    });
    const secondOperation: ConsoleOperation = {
      ...operation,
      operationId: 'operation-2',
    };
    const applyOperation = consoleOperationApply(fakes.dependencies);
    const firstCall = applyOperation('project', operation);
    const secondCall = applyOperation('project', secondOperation);

    await expect(firstCall).resolves.toEqual(outcome);
    await expect(secondCall).resolves.toEqual(outcome);
    expect(fakes.applierCalls).toEqual([operation, secondOperation]);
  });

  it('records one upsert revision from the item read after an applied operation', async () => {
    const currentItem: ConsoleProjectItem = {
      projectItemId: 'item-1',
      kind: 'Issue',
      number: 1,
      title: 'Mutated after apply',
      status: 'Done',
      storyOptionId: null,
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: '2026-12-25T00:00:00.000Z',
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    };
    const fakes = createFakes({
      loadedChangeLog: {
        projectCode: 'project',
        retainedEntryLimit: 10,
        latestRevision: 4,
        entries: [],
      },
      readCurrent: async () => ({ kind: 'found', projectItems: [currentItem] }),
    });

    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual({ kind: 'applied' });
    expect(fakes.events).toEqual([
      'readCurrent',
      'apply',
      'ledger',
      'readCurrent',
      'changeLog',
    ]);
    expect(fakes.savedChangeLogs).toEqual([
      {
        projectCode: 'project',
        retainedEntryLimit: 10,
        latestRevision: 5,
        entries: [
          {
            revision: 5,
            change: { kind: 'upsert', projectItem: currentItem },
          },
        ],
      },
    ]);
  });

  it('records a closed-elsewhere rejection without appending a revision', async () => {
    const rejectedClosedElsewhere: ConsoleOperationOutcome = {
      kind: 'rejected',
      reason: 'projectItemClosedElsewhere',
    };

    const fakes = createFakes({
      apply: async () => rejectedClosedElsewhere,
    });

    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(rejectedClosedElsewhere);
    expect(fakes.savedLedgers).toEqual([
      { entries: [{ operation, outcome: rejectedClosedElsewhere }] },
    ]);
    expect(fakes.savedChangeLogs).toEqual([]);
  });
});
