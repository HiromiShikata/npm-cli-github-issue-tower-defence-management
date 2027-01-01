import type { PendingOperationValue } from '../domain/PendingOperation';
import { transitionPendingOperation } from '../domain/PendingOperationTransition';
import type { Clock } from './adapter-interface/clock';
import type { PendingOperationValueOperation } from './adapter-interface/localPendingOperationRepository';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import {
  type ServerGateway,
  type ServerOperationSubmitResult,
  ServerOperationUnsupportedKindError,
} from './adapter-interface/serverGateway';

export type PendingOperationSendQueueDependencies = {
  localStore: LocalStoreRepositories;
  serverGateway: ServerGateway;
  clock: Clock;
  waitMilliseconds?: (milliseconds: number) => Promise<void>;
};
export const OPERATION_SEND_ATTEMPT_COUNT = 3;
export const OPERATION_SEND_RETRY_BACKOFF_MILLISECONDS = 100;
export type PendingOperationSendQueueResult = {
  kind: 'sent';
  appliedOperationIds: string[];
  rejectedOperationIds: string[];
  unreachedOperationId: string | null;
};
const requireTransitioned = (
  result: ReturnType<typeof transitionPendingOperation>,
): PendingOperationValueOperation => {
  if (result.outcome === 'Transitioned' && 'value' in result.operation)
    return result.operation as PendingOperationValueOperation;
  throw new Error('Pending operation transition invariant violated');
};

export const pendingOperationSendQueue = (
  dependencies: PendingOperationSendQueueDependencies,
): ((pjcode: string) => Promise<PendingOperationSendQueueResult>) => {
  const {
    localStore,
    serverGateway,
    clock,
    waitMilliseconds = (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
  } = dependencies;
  return async (pjcode: string): Promise<PendingOperationSendQueueResult> => {
    const operations =
      await localStore.pendingOperationRepository.listByProject(pjcode);
    const operationsToSend = operations.map((operation) => {
      if (operation.state === 'Sending') {
        const queued = requireTransitioned(
          transitionPendingOperation(operation, { type: 'ServerUnreached' }),
        );
        return queued;
      }
      return operation;
    });
    for (
      let operationIndex = 0;
      operationIndex < operations.length;
      operationIndex += 1
    ) {
      if (operations[operationIndex]?.state === 'Sending') {
        const queuedOperation = operationsToSend[operationIndex];
        if (queuedOperation) {
          await localStore.pendingOperationRepository.save(
            pjcode,
            queuedOperation,
          );
        }
      }
    }
    const appliedOperationIds: string[] = [];
    const rejectedOperationIds: string[] = [];
    const submissionErrors: unknown[] = [];
    const failedProjectItemIds = new Set<string | null>();
    let unreachedOperationId: string | null = null;
    for (const operation of operationsToSend) {
      if (
        operation.state !== 'Queued' &&
        operation.state !== 'Rejected' &&
        operation.state !== 'Sending'
      ) {
        throw new Error('Pending operation transition invariant violated');
      }
    }
    for (const operation of operationsToSend) {
      if (operation.state !== 'Queued') continue;
      if (failedProjectItemIds.has(operation.projectItemId)) continue;
      const sending = requireTransitioned(
        transitionPendingOperation(operation, { type: 'Send' }),
      );
      await localStore.pendingOperationRepository.save(pjcode, sending);
      const submission = {
        operationId: sending.operationId,
        projectItemId: sending.projectItemId,
        value: {
          kind: sending.kind,
          ...sending.value,
        } as PendingOperationValue,
      };
      let result: ServerOperationSubmitResult | null = null;
      try {
        for (
          let attempt = 0;
          attempt < OPERATION_SEND_ATTEMPT_COUNT;
          attempt += 1
        ) {
          result = await serverGateway.submitOperation(pjcode, submission);
          if (result.kind !== 'notReached') break;
          if (attempt + 1 < OPERATION_SEND_ATTEMPT_COUNT)
            await waitMilliseconds(OPERATION_SEND_RETRY_BACKOFF_MILLISECONDS);
        }
      } catch (error) {
        if (error instanceof ServerOperationUnsupportedKindError) {
          const rejected = requireTransitioned(
            transitionPendingOperation(sending, {
              type: 'ServerRejected',
              reason: 'unsupportedKind',
              at: clock.now(),
            }),
          );
          await localStore.pendingOperationRepository.save(pjcode, rejected);
          rejectedOperationIds.push(rejected.operationId);
          continue;
        }
        const queued = requireTransitioned(
          transitionPendingOperation(sending, { type: 'ServerUnreached' }),
        );
        await localStore.pendingOperationRepository.save(pjcode, queued);
        failedProjectItemIds.add(operation.projectItemId);
        submissionErrors.push(error);
        continue;
      }
      if (result === null)
        throw new Error('Operation submission result missing');
      if (result.kind === 'applied') {
        const applied = transitionPendingOperation(sending, {
          type: 'ServerApplied',
        });
        if (applied.outcome !== 'Removed') {
          throw new Error('Pending operation transition invariant violated');
        }
        await localStore.pendingOperationRepository.delete(
          pjcode,
          applied.operationId,
        );
        appliedOperationIds.push(applied.operationId);
      } else if (result.kind === 'rejected') {
        const rejected = requireTransitioned(
          transitionPendingOperation(sending, {
            type: 'ServerRejected',
            reason: result.reason,
            at: clock.now(),
          }),
        );
        await localStore.pendingOperationRepository.save(pjcode, rejected);
        rejectedOperationIds.push(rejected.operationId);
      } else {
        const queued = requireTransitioned(
          transitionPendingOperation(sending, { type: 'ServerUnreached' }),
        );
        await localStore.pendingOperationRepository.save(pjcode, queued);
        unreachedOperationId = queued.operationId;
        break;
      }
    }
    if (submissionErrors.length === 1) throw submissionErrors[0];
    if (submissionErrors.length > 1) throw new AggregateError(submissionErrors);
    return {
      kind: 'sent',
      appliedOperationIds,
      rejectedOperationIds,
      unreachedOperationId,
    };
  };
};
