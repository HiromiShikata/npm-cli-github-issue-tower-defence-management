import type {
  ConsoleOperation,
  ConsoleOperationKindName,
  ConsoleOperationOutcome,
} from '../../domain/consoleOperation';

export type ConsoleOperationApplier = {
  apply: (
    projectCode: string,
    operation: ConsoleOperation,
  ) => Promise<ConsoleOperationOutcome>;
};

export type ConsoleOperationApplicationState =
  | { kind: 'applied'; createdIssueUrl?: string }
  | { kind: 'notApplied' }
  | { kind: 'unreadable' };

export type ConsoleOperationKindApplier = {
  kinds: readonly ConsoleOperationKindName[];
  apply: (
    projectCode: string,
    operation: ConsoleOperation,
  ) => Promise<ConsoleOperationOutcome>;
  readApplicationState: (
    projectCode: string,
    operation: ConsoleOperation,
  ) => Promise<ConsoleOperationApplicationState>;
};

export type ConsoleOperationDispatcher = ConsoleOperationApplier & {
  supports: (kind: ConsoleOperationKindName) => boolean;
  readApplicationState: (
    projectCode: string,
    operation: ConsoleOperation,
  ) => Promise<ConsoleOperationApplicationState>;
};
