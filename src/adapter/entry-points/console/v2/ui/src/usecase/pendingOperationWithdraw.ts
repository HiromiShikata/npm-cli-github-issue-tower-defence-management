import type { PendingOperationState } from '../domain/PendingOperation';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';

export type PendingOperationWithdrawDependencies = {
  localStore: LocalStoreRepositories;
};

export type PendingOperationWithdrawResult =
  | { kind: 'withdrawn' }
  | { kind: 'notFound'; operationId: string }
  | { kind: 'refused'; from: PendingOperationState };

export const pendingOperationWithdraw =
  ({ localStore }: PendingOperationWithdrawDependencies) =>
  async ({
    pjcode,
    operationId,
  }: {
    pjcode: string;
    operationId: string;
  }): Promise<PendingOperationWithdrawResult> => {
    const operation = await localStore.pendingOperationRepository.find(
      pjcode,
      operationId,
    );
    if (!operation) return { kind: 'notFound', operationId };
    if (operation.state !== 'Queued')
      return { kind: 'refused', from: operation.state };
    await localStore.pendingOperationRepository.delete(
      pjcode,
      operation.operationId,
    );
    return { kind: 'withdrawn' };
  };
