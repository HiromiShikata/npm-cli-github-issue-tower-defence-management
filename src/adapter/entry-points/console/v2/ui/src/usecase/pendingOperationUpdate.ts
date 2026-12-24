import type { PendingOperationState } from '../domain/PendingOperation';
import { transitionPendingOperation } from '../domain/PendingOperationTransition';
import type { PendingOperationValueOperation } from './adapter-interface/localPendingOperationRepository';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
export type PendingOperationUpdateDependencies = {
  localStore: LocalStoreRepositories;
};
export type PendingOperationUpdateResult =
  | { kind: 'resent' }
  | { kind: 'notFound'; operationId: string }
  | { kind: 'refused'; from: PendingOperationState };
export const pendingOperationUpdate =
  ({ localStore }: PendingOperationUpdateDependencies) =>
  async ({
    pjcode,
    operationId,
  }: {
    pjcode: string;
    operationId: string;
  }): Promise<PendingOperationUpdateResult> => {
    const operation = await localStore.pendingOperationRepository.find(
      pjcode,
      operationId,
    );
    if (!operation) return { kind: 'notFound', operationId };
    const transition = transitionPendingOperation(operation, {
      type: 'Resend',
    });
    if (transition.outcome === 'Refused')
      return { kind: 'refused', from: transition.from };
    if (transition.outcome === 'Removed')
      throw new Error('Pending operation transition invariant violated');
    if (
      transition.outcome !== 'Transitioned' ||
      !('value' in transition.operation)
    )
      throw new Error('Pending operation transition invariant violated');
    await localStore.pendingOperationRepository.save(
      pjcode,
      transition.operation as PendingOperationValueOperation,
    );
    return { kind: 'resent' };
  };
