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

export const consoleOperationApply =
  (dependencies: ConsoleOperationApplyDependencies) =>
  async (
    projectCode: string,
    operation: ConsoleOperation,
  ): Promise<ConsoleOperationApplyResult> => {
    const ledger =
      await dependencies.operationLedgerRepository.load(projectCode);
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
    const recordResult = consoleOperationLedgerRecord(
      ledger,
      operation,
      outcome,
    );
    if (recordResult.kind === 'operationIdConflict') {
      return { kind: 'operationIdConflict' };
    }
    if (recordResult.kind === 'alreadyRecorded') {
      return recordResult.outcome;
    }
    if (outcome.kind !== 'applied' && outcome.kind !== 'rejected') {
      return outcome;
    }
    await dependencies.operationLedgerRepository.save(
      projectCode,
      recordResult.ledger,
    );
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
