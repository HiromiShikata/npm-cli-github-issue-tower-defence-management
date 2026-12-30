import type {
  ConsoleAcceptedOperation,
  ConsoleOperationJournal,
} from './consoleOperationJournal';

export const recoverConsoleOperations = (options: {
  journal: ConsoleOperationJournal;
  hasResult: (actionId: string) => boolean;
  enqueue: (operation: ConsoleAcceptedOperation) => void;
}): void => {
  for (const operation of options.journal.list()) {
    if (options.hasResult(operation.actionId))
      options.journal.complete(operation.actionId);
    else options.enqueue(operation);
  }
};
