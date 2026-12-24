import type { PendingOperationState } from '../domain/PendingOperation';
import { transitionPendingOperation } from '../domain/PendingOperationTransition';
import type { Clock } from './adapter-interface/clock';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import { pendingOperationScreenRedraw } from './pendingOperationCreate';
import type { ScreenData } from './screenData';
export type PendingOperationDeleteDependencies = {
  localStore: LocalStoreRepositories;
  clock: Clock;
};
export type PendingOperationDeleteResult =
  | { kind: 'deleted'; screen: ScreenData }
  | { kind: 'notFound'; operationId: string }
  | { kind: 'refused'; from: PendingOperationState }
  | { kind: 'projectNotCached'; pjcode: string };
export const pendingOperationDelete =
  ({ localStore, clock }: PendingOperationDeleteDependencies) =>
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
    const project = await localStore.projectRepository.load(pjcode);
    if (!project) return { kind: 'projectNotCached', pjcode };
    await localStore.pendingOperationRepository.delete(
      pjcode,
      transition.operationId,
    );
    const screen = await pendingOperationScreenRedraw({ localStore, clock })({
      pjcode,
      screenUrl,
      project,
      itemDetailProjectItemId,
    });
    return { kind: 'deleted', screen };
  };
