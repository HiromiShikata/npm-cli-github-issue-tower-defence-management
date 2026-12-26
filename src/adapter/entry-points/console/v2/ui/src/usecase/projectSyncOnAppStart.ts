import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ServerGateway } from './adapter-interface/serverGateway';
import { pendingOperationSendQueue } from './pendingOperationSendQueue';

export type ProjectSyncOnAppStartDependencies = {
  localStore: LocalStoreRepositories;
  serverGateway: ServerGateway;
  isOnline: boolean;
};

export const projectSyncOnAppStart =
  ({
    localStore,
    serverGateway,
    isOnline,
  }: ProjectSyncOnAppStartDependencies) =>
  async (pjcode: string): Promise<void> => {
    if (!isOnline) return;
    await pendingOperationSendQueue({ localStore, serverGateway })(pjcode);
  };
