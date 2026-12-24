import type { PendingOperationValueOperation } from './adapter-interface/localPendingOperationRepository';
import type {
  ServerChangesReadResult,
  ServerFullSnapshotResult,
  ServerGateway,
  ServerOperationSubmitResult,
} from './adapter-interface/serverGateway';

type Script<T> = T | ((...args: unknown[]) => T | Promise<T>);
export type InMemoryServerGatewayScript = {
  changes?: Script<ServerChangesReadResult>[];
  snapshots?: Script<ServerFullSnapshotResult>[];
  submissions?: Script<ServerOperationSubmitResult>[];
};
export type InMemoryServerGatewayCalls = {
  readChangesAfter: Array<[string, number]>;
  readFullSnapshot: Array<[string]>;
  submitOperation: Array<[string, PendingOperationValueOperation]>;
};
export const createInMemoryServerGateway = (
  script: InMemoryServerGatewayScript = {},
): ServerGateway & { calls: InMemoryServerGatewayCalls } => {
  const calls: InMemoryServerGatewayCalls = {
    readChangesAfter: [],
    readFullSnapshot: [],
    submitOperation: [],
  };
  const next = async <T>(
    scripts: Script<T>[] | undefined,
    args: unknown[],
  ): Promise<T> => {
    const value = (scripts ?? []).shift();
    if (value === undefined) throw new Error('No scripted server result');
    return typeof value === 'function'
      ? await (value as (...values: unknown[]) => T | Promise<T>)(...args)
      : value;
  };
  return {
    calls,
    readChangesAfter: async (...args) => {
      calls.readChangesAfter.push(args);
      return next(script.changes, args);
    },
    readFullSnapshot: async (...args) => {
      calls.readFullSnapshot.push(args);
      return next(script.snapshots, args);
    },
    submitOperation: async (...args) => {
      calls.submitOperation.push(args);
      return next(script.submissions, args);
    },
  };
};
