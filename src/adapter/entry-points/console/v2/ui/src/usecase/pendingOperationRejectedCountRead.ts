import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
export type PendingOperationRejectedCountReadDependencies = {
  localStore: LocalStoreRepositories;
};
export const pendingOperationRejectedCountRead =
  ({ localStore }: PendingOperationRejectedCountReadDependencies) =>
  async (pjcode: string): Promise<number> =>
    (await localStore.pendingOperationRepository.listByProject(pjcode)).filter(
      (operation) => operation.state === 'Rejected',
    ).length;
