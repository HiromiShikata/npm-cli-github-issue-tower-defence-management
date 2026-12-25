import {
  consoleChangeLogAppend,
  consoleChangeLogCreate,
} from '../domain/consoleChangeLog';
import {
  consoleOperationLedgerRecord,
  type ConsoleOperation,
  type ConsoleOperationOutcome,
} from '../domain/consoleOperation';
import type { ConsoleOperationApplier } from './adapter-interface/consoleOperationApplier';
import type { ConsoleOperationLedgerRepository } from './adapter-interface/consoleOperationLedgerRepository';
import type { ConsoleProjectItemSource } from './adapter-interface/consoleProjectItemSource';
import type { ConsoleChangeLogRepository } from './adapter-interface/consoleChangeLogRepository';

export type ConsoleOperationApplyDependencies = {
  operationApplier: ConsoleOperationApplier;
  operationLedgerRepository: ConsoleOperationLedgerRepository;
  projectItemSource: ConsoleProjectItemSource;
  changeLogRepository: ConsoleChangeLogRepository;
};

export type ConsoleOperationApplyResult =
  | ConsoleOperationOutcome
  | { kind: 'unknownProject' }
  | { kind: 'operationIdConflict' };

const projectLedgerLocks = new Map<string, Promise<void>>();

const withProjectLedgerLock = async <T>(
  projectCode: string,
  action: () => Promise<T>,
): Promise<T> => {
  const previous = projectLedgerLocks.get(projectCode) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  projectLedgerLocks.set(projectCode, current);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (projectLedgerLocks.get(projectCode) === current) {
      projectLedgerLocks.delete(projectCode);
    }
  }
};

export const consoleOperationApply = (
  dependencies: ConsoleOperationApplyDependencies,
) => {
  const inFlight = new Map<string, Promise<ConsoleOperationApplyResult>>();

  const apply = async (
    projectCode: string,
    operation: ConsoleOperation,
  ): Promise<ConsoleOperationApplyResult> => {
    const ledger = await withProjectLedgerLock(projectCode, () =>
      dependencies.operationLedgerRepository.load(projectCode),
    );
    const existingEntry = ledger.entries.find(
      (entry) => entry.operation.operationId === operation.operationId,
    );
    if (existingEntry !== undefined) {
      if (
        existingEntry.operation.kind === operation.kind &&
        existingEntry.operation.projectItemId === operation.projectItemId
      ) {
        return existingEntry.outcome;
      }
      return { kind: 'operationIdConflict' };
    }

    const sourceResult =
      await dependencies.projectItemSource.readCurrent(projectCode);
    if (sourceResult.kind === 'unknownProject') {
      return { kind: 'unknownProject' };
    }

    const outcome = await dependencies.operationApplier.apply(
      projectCode,
      operation,
    );
    if (outcome.kind !== 'applied' && outcome.kind !== 'rejected') {
      return outcome;
    }
    const recordResult = await withProjectLedgerLock(projectCode, async () => {
      const currentLedger =
        await dependencies.operationLedgerRepository.load(projectCode);
      const result = consoleOperationLedgerRecord(
        currentLedger,
        operation,
        outcome,
      );
      if (result.kind === 'recorded') {
        await dependencies.operationLedgerRepository.save(
          projectCode,
          result.ledger,
        );
      }
      return result;
    });
    if (recordResult.kind === 'operationIdConflict') {
      return { kind: 'operationIdConflict' };
    }
    if (recordResult.kind === 'alreadyRecorded') {
      return recordResult.outcome;
    }
    if (outcome.kind === 'applied') {
      const currentResult =
        await dependencies.projectItemSource.readCurrent(projectCode);
      if (currentResult.kind === 'unknownProject') {
        return { kind: 'unknownProject' };
      }
      const currentItem = currentResult.projectItems.find(
        (projectItem) => projectItem.projectItemId === operation.projectItemId,
      );
      if (currentItem === undefined) {
        return outcome;
      }
      const loadedLog =
        await dependencies.changeLogRepository.load(projectCode);
      let log = loadedLog;
      if (log === undefined) {
        const creation = consoleChangeLogCreate(projectCode, 10);
        if (creation.kind !== 'created') return outcome;
        log = creation.log;
      }
      await dependencies.changeLogRepository.save(
        consoleChangeLogAppend(log, [
          { kind: 'upsert', projectItem: currentItem },
        ]),
      );
    }
    return outcome;
  };

  return (projectCode: string, operation: ConsoleOperation) => {
    const key = `${projectCode}\u0000${operation.operationId}`;
    const existing = inFlight.get(key);
    if (existing !== undefined) return existing;
    const promise = apply(projectCode, operation);
    inFlight.set(key, promise);
    void promise
      .finally(() => {
        if (inFlight.get(key) === promise) inFlight.delete(key);
      })
      .catch(() => undefined);
    return promise;
  };
};
