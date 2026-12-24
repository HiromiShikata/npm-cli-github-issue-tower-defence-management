import type { Clock } from './adapter-interface/clock';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ServerGateway } from './adapter-interface/serverGateway';
import type {
  SyncCursorFullSyncInput,
  SyncCursorFullSyncResult,
} from './syncCursorFullSync';
export type ProjectItemApplyPatchDependencies = {
  localStore: LocalStoreRepositories;
  serverGateway: ServerGateway;
  clock: Clock;
  syncCursorFullSync: (
    input?: SyncCursorFullSyncInput,
  ) => Promise<SyncCursorFullSyncResult>;
};
export type ProjectItemApplyPatchResult =
  | { kind: 'upToDate'; revision: number }
  | {
      kind: 'applied';
      revision: number;
      upsertedCount: number;
      deletedCount: number;
    }
  | {
      kind: 'fullSyncRun';
      reason: 'cursorOlderThanRetainedRange' | 'cursorAheadOfLatestRevision';
      fullSync: SyncCursorFullSyncResult;
    }
  | { kind: 'unknownProject' }
  | { kind: 'invalidCursorRevision' };
export const projectItemApplyPatch =
  ({
    localStore,
    serverGateway,
    syncCursorFullSync,
  }: ProjectItemApplyPatchDependencies) =>
  async (pjcode: string): Promise<ProjectItemApplyPatchResult> => {
    const cursor = await localStore.syncCursorRepository.load(pjcode);
    const result = await serverGateway.readChangesAfter(
      pjcode,
      cursor?.revision ?? 0,
    );
    if (
      result.kind === 'unknownProject' ||
      result.kind === 'invalidCursorRevision'
    )
      return result;
    if (result.kind === 'upToDate')
      return { kind: 'upToDate', revision: result.latestRevision };
    if (result.kind === 'fullResyncRequired') {
      return {
        kind: 'fullSyncRun',
        reason: result.reason,
        fullSync: await syncCursorFullSync({ pjcode, trigger: 'forced' }),
      };
    }
    const upsertedItems = result.entries.flatMap((entry) =>
      entry.change.kind === 'upsert' ? [entry.change.projectItem] : [],
    );
    const deletedItemIds = result.entries.flatMap((entry) =>
      entry.change.kind === 'delete' ? [entry.change.projectItemId] : [],
    );
    if (upsertedItems.length > 0)
      await localStore.projectItemRepository.upsertMany(pjcode, upsertedItems);
    if (deletedItemIds.length > 0)
      await localStore.projectItemRepository.deleteMany(pjcode, deletedItemIds);
    await localStore.syncCursorRepository.save({
      pjcode,
      revision: result.latestRevision,
      lastFullSyncAt: cursor?.lastFullSyncAt ?? null,
    });
    return {
      kind: 'applied',
      revision: result.latestRevision,
      upsertedCount: upsertedItems.length,
      deletedCount: deletedItemIds.length,
    };
  };
