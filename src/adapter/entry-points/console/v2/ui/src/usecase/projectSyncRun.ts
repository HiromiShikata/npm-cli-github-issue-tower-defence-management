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
    let sendQueue: PendingOperationSendQueueResult | null = null;
    let sendError: unknown = null;
    try {
      sendQueue = await pendingOperationSendQueue({
        localStore,
        serverGateway,
      })(pjcode);
    } catch (error) {
      sendError = error;
    }
    let patch: ProjectItemApplyPatchResult | null = null;
    let patchError: unknown = null;
    try {
      patch = await projectItemApplyPatch({
        localStore,
        serverGateway,
        clock,
        syncCursorFullSync: (input) =>
          fullSync(input ?? { pjcode, trigger: 'forced' }),
      })(pjcode);
    } catch (error) {
      patchError = error;
    }
    let fullSyncResult: SyncCursorFullSyncResult | null = null;
    let fullSyncError: unknown = null;
    try {
      fullSyncResult = await fullSync({ pjcode, trigger: 'whenDue' });
    } catch (error) {
      fullSyncError = error;
    }
    if (sendError !== null) throw sendError;
    if (patchError !== null) throw patchError;
    if (fullSyncError !== null) throw fullSyncError;
    if (sendQueue === null || patch === null || fullSyncResult === null)
      throw new Error('Project sync result invariant violated');
    return {
      sendQueue,
      patch,
      fullSync: fullSyncResult,
    };
  };
