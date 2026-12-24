import type { Clock } from './adapter-interface/clock';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ServerGateway } from './adapter-interface/serverGateway';
import type { PendingOperationSendQueueResult } from './pendingOperationSendQueue';
import { pendingOperationSendQueue } from './pendingOperationSendQueue';
import type { ProjectItemApplyPatchResult } from './projectItemApplyPatch';
import { projectItemApplyPatch } from './projectItemApplyPatch';
import type { SyncCursorFullSyncResult } from './syncCursorFullSync';
import { syncCursorFullSync } from './syncCursorFullSync';

export type ProjectSyncRunDependencies = {
  localStore: LocalStoreRepositories;
  serverGateway: ServerGateway;
  clock: Clock;
};
export type ProjectSyncRunResult = {
  sendQueue: PendingOperationSendQueueResult;
  patch: ProjectItemApplyPatchResult;
  fullSync: SyncCursorFullSyncResult;
};

export const projectSyncRun =
  ({ localStore, serverGateway, clock }: ProjectSyncRunDependencies) =>
  async (pjcode: string): Promise<ProjectSyncRunResult> => {
    const fullSync = syncCursorFullSync({
      localStore,
      serverGateway,
      clock,
    });
    const sendQueue = await pendingOperationSendQueue({
      localStore,
      serverGateway,
    })(pjcode);
    const patch = await projectItemApplyPatch({
      localStore,
      serverGateway,
      clock,
      syncCursorFullSync: (input) =>
        fullSync(input ?? { pjcode, trigger: 'forced' }),
    })(pjcode);
    return {
      sendQueue,
      patch,
      fullSync: await fullSync({ pjcode, trigger: 'whenDue' }),
    };
  };
