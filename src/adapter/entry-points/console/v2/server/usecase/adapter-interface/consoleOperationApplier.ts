import type {
  ConsoleOperation,
  ConsoleOperationOutcome,
} from '../../domain/consoleOperation';

export type ConsoleOperationApplier = {
  apply: (
    projectCode: string,
    operation: ConsoleOperation,
  ) => Promise<ConsoleOperationOutcome>;
};
