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
    const result = await localStore.pendingOperationRepository.deleteIfQueued(
      pjcode,
      operationId,
    );
    if (result.kind === 'notFound') return { kind: 'notFound', operationId };
    if (result.kind === 'refused') return result;
    return { kind: 'withdrawn' };
  };
