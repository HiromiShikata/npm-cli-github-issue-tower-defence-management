import type {
  ConsoleOperation,
  ConsoleOperationLedger,
  ConsoleOperationLedgerOutcome,
  ConsoleOperationOutcome,
  ConsoleOperationKindName,
} from '../domain/consoleOperation';
import type {
  ConsoleOperationDispatcher,
  ConsoleOperationApplicationState,
} from './adapter-interface/consoleOperationApplier';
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
const applyingOutcome: ConsoleOperationLedgerOutcome = { kind: 'applying' };
const rejectedOutcome: ConsoleOperationOutcome = {
  kind: 'rejected',
  reason: 'projectItemNotFound',
};

type OperationFakes = {
  applierCalls: ConsoleOperation[];
  savedLedgers: ConsoleOperationLedger[];
  dependencies: {
    operationApplier: ConsoleOperationDispatcher;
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
  supports?: (kind: ConsoleOperationKindName) => boolean;
  readApplicationState?: (
    projectCode: string,
    operation: ConsoleOperation,
  ) => Promise<ConsoleOperationApplicationState>;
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
        supports: input.supports ?? (() => true),
        readApplicationState:
          input.readApplicationState ?? (async () => ({ kind: 'unreadable' })),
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
      const fakes = createFakes({ apply, supports: () => false });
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
      expect(apply).not.toHaveBeenCalled();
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
      expect(fakes.savedLedgers.at(-1)).toEqual({
        entries: [{ operation, outcome: expectedOutcome }],
      });
      expect(fakes.savedLedgers[0]).toEqual({
        entries: [{ operation, outcome: applyingOutcome }],
      });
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
      expect(fakes.savedLedgers).toEqual(
        testCase.error === applyError
          ? [{ entries: [{ operation, outcome: applyingOutcome }] }]
          : [],
      );
      if (testCase.error === saveError) expect(fakes.applierCalls).toEqual([]);
    }
  });

  it('keeps applying after retryable and checks application state before retrying', async () => {
    const retryableOutcome: ConsoleOperationOutcome = {
      kind: 'retryable',
      reason: 'githubRequestFailed',
    };

    const fakes = createFakes({
      apply: async () => retryableOutcome,
      readApplicationState: async () => ({ kind: 'notApplied' }),
    });

    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(retryableOutcome);
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(retryableOutcome);
    expect(fakes.applierCalls).toEqual([operation, operation]);
    expect(fakes.savedLedgers).toEqual([
      { entries: [{ operation, outcome: applyingOutcome }] },
      { entries: [{ operation, outcome: applyingOutcome }] },
    ]);
    expect(fakes.savedChangeLogs).toEqual([]);
  });

  it('reconciles an applying entry as applied without calling apply', async () => {
    const fakes = createFakes({
      ledger: {
        entries: [{ operation, outcome: applyingOutcome }],
      },
      readApplicationState: async () => ({ kind: 'applied' }),
      loadedChangeLog: {
        projectCode: 'project',
        retainedEntryLimit: 10,
        latestRevision: 0,
        entries: [],
      },
    });
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(outcome);
    expect(fakes.applierCalls).toEqual([]);
    expect(fakes.events.indexOf('changeLog')).toBeLessThan(
      fakes.events.indexOf('ledger'),
    );
  });

  it('reconciles an already-applied CreateTaskStatus with its created issue URL', async () => {
    const createTaskOperation: ConsoleOperation = {
      operationId: 'create-task-operation',
      kind: 'CreateTaskStatus',
      projectItemId: null,
      value: {
        kind: 'CreateTaskStatus',
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
      },
    };
    const fakes = createFakes({
      ledger: {
        entries: [{ operation: createTaskOperation, outcome: applyingOutcome }],
      },
      readApplicationState: async () => ({
        kind: 'applied',
        createdIssueUrl: 'https://github.com/example/repository/issues/14',
      }),
    });

    await expect(
      consoleOperationApply(fakes.dependencies)('project', createTaskOperation),
    ).resolves.toEqual({
      kind: 'applied',
      createdIssueUrl: 'https://github.com/example/repository/issues/14',
    });
    expect(fakes.applierCalls).toEqual([]);
  });

  it('returns retryable and leaves applying when the application state is unreadable', async () => {
    const fakes = createFakes({
      ledger: {
        entries: [{ operation, outcome: applyingOutcome }],
      },
      readApplicationState: async () => ({ kind: 'unreadable' }),
    });
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual({ kind: 'retryable', reason: 'githubRequestFailed' });
    expect(fakes.applierCalls).toEqual([]);
    expect(fakes.savedLedgers).toEqual([]);
  });

  it('appends a delete revision when an applied item is absent and no revision for project operations', async () => {
    const fakes = createFakes({
      loadedChangeLog: {
        projectCode: 'project',
        retainedEntryLimit: 10,
        latestRevision: 0,
        entries: [],
      },
      readCurrent: async () => ({ kind: 'found', projectItems: [] }),
    });
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(outcome);
    expect(fakes.savedChangeLogs[0].entries[0].change).toEqual({
      kind: 'delete',
      projectItemId: 'item-1',
    });
    const projectOperation = {
      ...operation,
      projectItemId: null,
    };
    const projectFakes = createFakes({
      loadedChangeLog: {
        projectCode: 'project',
        retainedEntryLimit: 10,
        latestRevision: 0,
        entries: [],
      },
      readCurrent: async () => ({ kind: 'found', projectItems: [] }),
    });
    await consoleOperationApply(projectFakes.dependencies)(
      'project',
      projectOperation,
    );
    expect(projectFakes.savedChangeLogs).toEqual([]);
  });

  it('does not apply again when settling the ledger fails after GitHub applied the operation', async () => {
    let ledger: ConsoleOperationLedger = { entries: [] };
    let saveCount = 0;
    const savedLedgers: ConsoleOperationLedger[] = [];
    const fakes = createFakes({
      load: async () => ledger,
      save: async (_projectCode, nextLedger) => {
        saveCount += 1;
        savedLedgers.push(nextLedger);
        if (saveCount === 1 || saveCount === 3) ledger = nextLedger;
        else throw new Error('settled ledger save');
      },
      readApplicationState: async () => ({ kind: 'applied' }),
      loadedChangeLog: {
        projectCode: 'project',
        retainedEntryLimit: 10,
        latestRevision: 0,
        entries: [],
      },
    });
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).rejects.toThrow('settled ledger save');
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(outcome);
    expect(fakes.applierCalls).toEqual([operation]);
    expect(savedLedgers).toEqual([
      { entries: [{ operation, outcome: applyingOutcome }] },
      { entries: [{ operation, outcome }] },
      { entries: [{ operation, outcome }] },
    ]);
  });

  it('keeps applying when the item re-read fails and retries without applying', async () => {
    let ledger: ConsoleOperationLedger = { entries: [] };
    let readCount = 0;
    const fakes = createFakes({
      load: async () => ledger,
      save: async (_projectCode, nextLedger) => {
        ledger = nextLedger;
      },
      readCurrent: async () => {
        readCount += 1;
        if (readCount === 2) throw new Error('item re-read');
        return { kind: 'found', projectItems: [] };
      },
      readApplicationState: async () => ({ kind: 'applied' }),
      loadedChangeLog: {
        projectCode: 'project',
        retainedEntryLimit: 10,
        latestRevision: 0,
        entries: [],
      },
    });
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).rejects.toThrow('item re-read');
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(outcome);
    expect(fakes.applierCalls).toEqual([operation]);
    expect(ledger).toEqual({ entries: [{ operation, outcome }] });
    expect(fakes.savedChangeLogs).toHaveLength(1);
  });

  it('keeps applying when the change-log save fails and retries without applying', async () => {
    let ledger: ConsoleOperationLedger = { entries: [] };
    let changeLogSaveCount = 0;
    const fakes = createFakes({
      load: async () => ledger,
      save: async (_projectCode, nextLedger) => {
        ledger = nextLedger;
      },
      readCurrent: async () => ({ kind: 'found', projectItems: [] }),
      readApplicationState: async () => ({ kind: 'applied' }),
      loadedChangeLog: {
        projectCode: 'project',
        retainedEntryLimit: 10,
        latestRevision: 0,
        entries: [],
      },
    });
    fakes.dependencies.changeLogRepository.save = async (log) => {
      changeLogSaveCount += 1;
      if (changeLogSaveCount === 1) throw new Error('change-log save');
      fakes.savedChangeLogs.push(log);
    };
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).rejects.toThrow('change-log save');
    expect(ledger).toEqual({
      entries: [{ operation, outcome: applyingOutcome }],
    });
    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(outcome);
    expect(fakes.applierCalls).toEqual([operation]);
    expect(ledger).toEqual({ entries: [{ operation, outcome }] });
    expect(fakes.savedChangeLogs).toHaveLength(1);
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

  it('returns operationIdConflict for a concurrent request with different operation details', async () => {
    let releaseApply: () => void = () => undefined;
    const applyGate = new Promise<void>((resolve) => {
      releaseApply = resolve;
    });
    const conflictingOperation: ConsoleOperation = {
      ...operation,
      kind: 'Comment',
      value: { kind: 'Comment', commentBody: 'Different operation' },
    };
    const fakes = createFakes({
      apply: async () => {
        await applyGate;
        return outcome;
      },
    });
    const applyOperation = consoleOperationApply(fakes.dependencies);
    const firstCall = applyOperation('project', operation);
    const secondCall = applyOperation('project', conflictingOperation);
    releaseApply();
    await expect(firstCall).resolves.toEqual(outcome);
    await expect(secondCall).resolves.toEqual({ kind: 'operationIdConflict' });
    expect(fakes.applierCalls).toEqual([operation]);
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
      readApplicationState: async () => ({ kind: 'notApplied' }),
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
    expect(fakes.savedLedgers).toEqual([
      { entries: [{ operation, outcome: applyingOutcome }] },
      { entries: [{ operation, outcome: applyingOutcome }] },
      { entries: [{ operation, outcome }] },
    ]);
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
      'ledger',
      'apply',
      'readCurrent',
      'changeLog',
      'ledger',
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
      { entries: [{ operation, outcome: applyingOutcome }] },
      { entries: [{ operation, outcome: rejectedClosedElsewhere }] },
    ]);
    expect(fakes.savedChangeLogs).toEqual([]);
  });

  it('keeps revisions from concurrent operations in one project', async () => {
    const secondOperation: ConsoleOperation = {
      ...operation,
      operationId: 'operation-2',
      projectItemId: 'item-2',
    };
    const projectItems: ConsoleProjectItem[] = [
      {
        projectItemId: 'item-1',
        kind: 'Issue',
        number: 1,
        title: 'First item',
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
      },
      {
        projectItemId: 'item-2',
        kind: 'Issue',
        number: 2,
        title: 'Second item',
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
      },
    ];
    let currentLog: ConsoleChangeLog | undefined = {
      projectCode: 'project',
      retainedEntryLimit: 1000,
      latestRevision: 0,
      entries: [],
    };
    const fakes = createFakes({
      readCurrent: async () => ({ kind: 'found', projectItems }),
    });
    fakes.dependencies.changeLogRepository.load = async () => {
      const loadedLog = currentLog;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      return loadedLog;
    };
    fakes.dependencies.changeLogRepository.save = async (log) => {
      await Promise.resolve();
      currentLog = log;
      fakes.savedChangeLogs.push(log);
    };

    const applyOperation = consoleOperationApply(fakes.dependencies);
    const firstCall = applyOperation('project', operation);
    const secondCall = applyOperation('project', secondOperation);

    await expect(firstCall).resolves.toEqual(outcome);
    await expect(secondCall).resolves.toEqual(outcome);
    expect(currentLog).toEqual({
      projectCode: 'project',
      retainedEntryLimit: 1000,
      latestRevision: 2,
      entries: [
        {
          revision: 1,
          change: { kind: 'upsert', projectItem: projectItems[0] },
        },
        {
          revision: 2,
          change: { kind: 'upsert', projectItem: projectItems[1] },
        },
      ],
    });
  });

  it('retains 1000 entries when creating a change log during apply', async () => {
    const fakes = createFakes({});

    await expect(
      consoleOperationApply(fakes.dependencies)('project', operation),
    ).resolves.toEqual(outcome);
    expect(fakes.savedChangeLogs).toHaveLength(1);
    expect(fakes.savedChangeLogs[0]?.retainedEntryLimit).toBe(1000);
  });
});
