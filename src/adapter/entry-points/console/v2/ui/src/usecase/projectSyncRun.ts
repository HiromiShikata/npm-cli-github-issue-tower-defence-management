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

type ProjectSyncRunOutcome<Value> =
  { ok: true; value: Value } | { ok: false; error: unknown };

const projectSyncRunOutcome = async <Value>(
  operation: () => Promise<Value>,
): Promise<ProjectSyncRunOutcome<Value>> => {
  try {
    return { ok: true, value: await operation() };
  } catch (error) {
    return { ok: false, error };
  }
};

const projectSyncRunValue = <Value>(
  outcome: ProjectSyncRunOutcome<Value>,
): Value => {
  if (outcome.ok) return outcome.value;
  throw outcome.error;
};

export const projectSyncRun =
  ({ localStore, serverGateway, clock }: ProjectSyncRunDependencies) =>
  async (pjcode: string): Promise<ProjectSyncRunResult> => {
    const fullSync = syncCursorFullSync({
      localStore,
      serverGateway,
      clock,
    });
    const sendQueue = await projectSyncRunOutcome(() =>
      pendingOperationSendQueue({
        localStore,
        serverGateway,
        clock,
      })(pjcode),
    );
    const patch = await projectSyncRunOutcome(() =>
      projectItemApplyPatch({
        localStore,
        serverGateway,
        clock,
        syncCursorFullSync: (input) =>
          fullSync(input ?? { pjcode, trigger: 'forced' }),
      })(pjcode),
    );
    const fullSyncResult = await projectSyncRunOutcome(() =>
      fullSync({ pjcode, trigger: 'whenDue' }),
    );
    const failures = [sendQueue, patch, fullSyncResult].flatMap((outcome) =>
      outcome.ok ? [] : [outcome.error],
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures);
    return {
      sendQueue: projectSyncRunValue(sendQueue),
      patch: projectSyncRunValue(patch),
      fullSync: projectSyncRunValue(fullSyncResult),
    };
  };
