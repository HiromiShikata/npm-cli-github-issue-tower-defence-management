import type {
  ConsoleOperation,
  ConsoleOperationKindName,
} from '../domain/consoleOperation';
import type {
  ConsoleOperationDispatcher,
  ConsoleOperationKindApplier,
} from './adapter-interface/consoleOperationApplier';

export const consoleOperationDispatcher = (
  kindAppliers: readonly ConsoleOperationKindApplier[],
): ConsoleOperationDispatcher => {
  const appliersByKind = new Map<
    ConsoleOperationKindName,
    ConsoleOperationKindApplier
  >();
  for (const kindApplier of kindAppliers) {
    for (const kind of kindApplier.kinds) {
      if (appliersByKind.has(kind)) {
        throw new Error(`Duplicate console operation kind: ${kind}`);
      }
      appliersByKind.set(kind, kindApplier);
    }
  }

  const operationKind = (
    operation: ConsoleOperation,
  ): ConsoleOperationKindName => operation.value?.kind ?? operation.kind;

  return {
    supports: (kind) => appliersByKind.has(kind),
    apply: async (projectCode, operation) => {
      const kind = operationKind(operation);
      const kindApplier = appliersByKind.get(kind);
      if (kindApplier === undefined) {
        return { kind: 'unsupportedKind', operationKind: kind };
      }
      return kindApplier.apply(projectCode, operation);
    },
    readApplicationState: async (projectCode, operation) => {
      const kindApplier = appliersByKind.get(operationKind(operation));
      if (kindApplier === undefined) {
        return { kind: 'unreadable' };
      }
      return kindApplier.readApplicationState(projectCode, operation);
    },
  };
};
