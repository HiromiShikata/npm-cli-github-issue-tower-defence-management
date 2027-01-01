import type { Clock } from './adapter-interface/clock';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ServerGateway } from './adapter-interface/serverGateway';
import { pendingOperationSendQueue } from './pendingOperationSendQueue';

export type ProjectSyncOnAppStartDependencies = {
  localStore: LocalStoreRepositories;
  serverGateway: ServerGateway;
  clock: Clock;
  isOnline: () => boolean;
};

export const projectSyncOnAppStart =
  ({
    localStore,
    serverGateway,
    clock,
    isOnline,
  }: ProjectSyncOnAppStartDependencies) =>
  async (pjcode: string): Promise<void> => {
    if (!isOnline()) return;
    await pendingOperationSendQueue({ localStore, serverGateway, clock })(
      pjcode,
    );
  };
