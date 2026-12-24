import type { PendingOperationState } from '../domain/PendingOperation';
import { transitionPendingOperation } from '../domain/PendingOperationTransition';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
export type PendingOperationDeleteDependencies = {
  localStore: LocalStoreRepositories;
};
export type PendingOperationDeleteResult =
  | { kind: 'deleted' }
  | { kind: 'notFound'; operationId: string }
  | { kind: 'refused'; from: PendingOperationState };
export const pendingOperationDelete =
  ({ localStore }: PendingOperationDeleteDependencies) =>
  async ({
    pjcode,
    operationId,
  }: {
    pjcode: string;
    operationId: string;
  }): Promise<PendingOperationDeleteResult> => {
    const operation = await localStore.pendingOperationRepository.find(
      pjcode,
      operationId,
    );
    if (!operation) return { kind: 'notFound', operationId };
    const transition = transitionPendingOperation(operation, {
      type: 'Cancel',
    });
    if (transition.outcome === 'Refused')
      return { kind: 'refused', from: transition.from };
    if (transition.outcome === 'Transitioned')
      throw new Error('Pending operation transition invariant violated');
    await localStore.pendingOperationRepository.delete(
      pjcode,
      transition.operationId,
    );
    return { kind: 'deleted' };
  };
