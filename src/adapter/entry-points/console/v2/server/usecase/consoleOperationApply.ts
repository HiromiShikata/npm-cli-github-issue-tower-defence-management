import {
  consoleChangeLogAppend,
  consoleChangeLogCreate,
} from '../domain/consoleChangeLog';
import {
  consoleOperationLedgerRecord,
  type ConsoleOperation,
  type ConsoleOperationOutcome,
  type ConsoleOperationLedger,
} from '../domain/consoleOperation';
import type { ConsoleOperationDispatcher } from './adapter-interface/consoleOperationApplier';
import type { ConsoleOperationLedgerRepository } from './adapter-interface/consoleOperationLedgerRepository';
import type { ConsoleProjectItemSource } from './adapter-interface/consoleProjectItemSource';
import type { ConsoleChangeLogRepository } from './adapter-interface/consoleChangeLogRepository';
import { withConsoleProjectLedgerLock } from './consoleProjectLedgerLock';

export type ConsoleOperationApplyDependencies = {
  operationApplier: ConsoleOperationDispatcher;
  operationLedgerRepository: ConsoleOperationLedgerRepository;
  projectItemSource: ConsoleProjectItemSource;
  changeLogRepository: ConsoleChangeLogRepository;
};

export type ConsoleOperationApplyResult =
  | ConsoleOperationOutcome
  | { kind: 'unknownProject' }
  | { kind: 'operationIdConflict' };

export const consoleOperationApply = (
  dependencies: ConsoleOperationApplyDependencies,
) => {
  const inFlight = new Map<string, Promise<ConsoleOperationApplyResult>>();

  const apply = async (
    projectCode: string,
    operation: ConsoleOperation,
  ): Promise<ConsoleOperationApplyResult> => {
    if (!dependencies.operationApplier.supports(operation.kind))
      return { kind: 'unsupportedKind', operationKind: operation.kind };

    const initial = await withConsoleProjectLedgerLock(
      projectCode,
      async () => {
        const ledger =
          await dependencies.operationLedgerRepository.load(projectCode);
        const existingEntry = ledger.entries.find(
          (entry) => entry.operation.operationId === operation.operationId,
        );
        if (existingEntry !== undefined) {
          if (
            existingEntry.operation.kind !== operation.kind ||
            existingEntry.operation.projectItemId !== operation.projectItemId
          )
            return { kind: 'conflict' as const };
          return { kind: 'existing' as const, ledger, entry: existingEntry };
        }
        const sourceResult =
          await dependencies.projectItemSource.readCurrent(projectCode);
        if (sourceResult.kind === 'unknownProject')
          return { kind: 'unknownProject' as const };
        const applyingLedger: ConsoleOperationLedger =
          consoleOperationLedgerRecord(ledger, operation, {
            kind: 'applying',
          }).ledger;
        await dependencies.operationLedgerRepository.save(
          projectCode,
          applyingLedger,
        );
        return { kind: 'reserved' as const };
      },
    );
    if (initial.kind === 'conflict') return { kind: 'operationIdConflict' };
    if (initial.kind === 'unknownProject') return initial;
    if (initial.kind === 'existing') {
      if (initial.entry.outcome.kind !== 'applying')
        return initial.entry.outcome;
      const state = await dependencies.operationApplier.readApplicationState(
        projectCode,
        operation,
      );
      if (state.kind === 'unreadable')
        return { kind: 'retryable', reason: 'githubRequestFailed' };
      if (state.kind === 'applied')
        return settleAppliedOperation(projectCode, operation, {
          kind: 'applied',
          ...(state.createdIssueUrl === undefined
            ? {}
            : { createdIssueUrl: state.createdIssueUrl }),
        });
    }

    const outcome = await dependencies.operationApplier.apply(
      projectCode,
      operation,
    );
    if (outcome.kind === 'retryable') return outcome;
    if (outcome.kind === 'unsupportedKind') return outcome;
    if (outcome.kind === 'rejected') {
      await settleLedger(projectCode, operation, outcome);
      return outcome;
    }
    return settleAppliedOperation(projectCode, operation, outcome);
  };

  const settleLedger = async (
    projectCode: string,
    operation: ConsoleOperation,
    outcome: ConsoleOperationOutcome,
  ): Promise<void> => {
    await withConsoleProjectLedgerLock(projectCode, async () => {
      const ledger =
        await dependencies.operationLedgerRepository.load(projectCode);
      const result = consoleOperationLedgerRecord(ledger, operation, outcome);
      if (result.kind === 'operationIdConflict')
        throw new Error('operationIdConflict');
      if (result.kind === 'recorded')
        await dependencies.operationLedgerRepository.save(
          projectCode,
          result.ledger,
        );
    });
  };

  const settleAppliedOperation = async (
    projectCode: string,
    operation: ConsoleOperation,
    outcome: Extract<ConsoleOperationOutcome, { kind: 'applied' }>,
  ): Promise<ConsoleOperationApplyResult> => {
    if (operation.projectItemId !== null) {
      const projectItemId = operation.projectItemId;
      await withConsoleProjectLedgerLock(projectCode, async () => {
        const currentResult =
          await dependencies.projectItemSource.readCurrent(projectCode);
        if (currentResult.kind === 'unknownProject') return;
        const currentItem = currentResult.projectItems.find(
          (projectItem) => projectItem.projectItemId === projectItemId,
        );
        const log = await dependencies.changeLogRepository.load(projectCode);
        const createdLog = consoleChangeLogCreate(projectCode, 1000);
        const baseLog =
          log ?? (createdLog.kind === 'created' ? createdLog.log : undefined);
        if (baseLog === undefined)
          throw new Error('Unable to create change log');
        await dependencies.changeLogRepository.save(
          consoleChangeLogAppend(baseLog, [
            currentItem === undefined
              ? { kind: 'delete', projectItemId }
              : { kind: 'upsert', projectItem: currentItem },
          ]),
        );
      });
    }
    await settleLedger(projectCode, operation, outcome);
    return outcome;
  };

  return (projectCode: string, operation: ConsoleOperation) => {
    const key = `${projectCode}\u0000${operation.operationId}\u0000${operation.kind}\u0000${operation.projectItemId}`;
    const operationPrefix = `${projectCode}\u0000${operation.operationId}\u0000`;
    const existing = inFlight.get(key);
    if (existing !== undefined) return existing;
    for (const [inFlightKey] of inFlight) {
      if (inFlightKey.startsWith(operationPrefix))
        return Promise.resolve({ kind: 'operationIdConflict' as const });
    }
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
