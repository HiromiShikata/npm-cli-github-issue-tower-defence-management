import type { PendingOperationState } from '../domain/PendingOperation';
import { transitionPendingOperation } from '../domain/PendingOperationTransition';
import type { Clock } from './adapter-interface/clock';
import type { PendingOperationValueOperation } from './adapter-interface/localPendingOperationRepository';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import { pendingOperationScreenRedraw } from './pendingOperationCreate';
export type PendingOperationUpdateDependencies = {
  localStore: LocalStoreRepositories;
  clock: Clock;
};
export type PendingOperationUpdateResult =
  | { kind: 'resent' }
  | { kind: 'notFound'; operationId: string }
  | { kind: 'refused'; from: PendingOperationState }
  | { kind: 'projectNotCached'; pjcode: string };
export const pendingOperationUpdate =
  ({ localStore, clock }: PendingOperationUpdateDependencies) =>
  async ({
    pjcode,
    operationId,
    screenUrl,
    itemDetailProjectItemId,
  }: {
    pjcode: string;
    operationId: string;
    screenUrl: string;
    itemDetailProjectItemId?: string;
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
    const project = await localStore.projectRepository.load(pjcode);
    if (!project) return { kind: 'projectNotCached', pjcode };
    await localStore.pendingOperationRepository.save(
      pjcode,
      transition.operation as PendingOperationValueOperation,
    );
    await pendingOperationScreenRedraw({ localStore, clock })({
      pjcode,
      screenUrl,
      project,
      itemDetailProjectItemId,
    });
    return { kind: 'resent' };
  };
