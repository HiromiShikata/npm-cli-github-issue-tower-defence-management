import type { Project } from '../domain/Project';
import {
  offlineStoryOptionIdsNoLongerPending,
  reconcileProjectItemsWithServer,
} from '../domain/SyncReconciliation';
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
    const latestItemChangesByProjectItemId = new Map<
      string,
      (typeof result.entries)[number]['change']
    >();
    const latestStoryChangesByStoryOptionId = new Map<
      string,
      (typeof result.entries)[number]['change']
    >();
    let project: Project | undefined;
    for (const entry of result.entries) {
      if (entry.change.kind === 'upsert' || entry.change.kind === 'delete') {
        const projectItemId =
          entry.change.kind === 'upsert'
            ? entry.change.projectItem.projectItemId
            : entry.change.projectItemId;
        latestItemChangesByProjectItemId.set(projectItemId, entry.change);
      } else if (
        entry.change.kind === 'upsertStory' ||
        entry.change.kind === 'deleteStory'
      ) {
        const storyOptionId =
          entry.change.kind === 'upsertStory'
            ? entry.change.story.storyOptionId
            : entry.change.storyOptionId;
        latestStoryChangesByStoryOptionId.set(storyOptionId, entry.change);
      } else {
        project = entry.change.project;
      }
    }
    const survivingItemChanges = [...latestItemChangesByProjectItemId.values()];
    const survivingStoryChanges = [
      ...latestStoryChangesByStoryOptionId.values(),
    ];
    const upsertedItems = survivingItemChanges.flatMap((change) =>
      change.kind === 'upsert' ? [change.projectItem] : [],
    );
    const deletedProjectItemIds = survivingItemChanges.flatMap((change) =>
      change.kind === 'delete' ? [change.projectItemId] : [],
    );
    const storyUpserts = survivingStoryChanges.flatMap((change) =>
      change.kind === 'upsertStory' ? [change.story] : [],
    );
    const deletedStoryOptionIds = survivingStoryChanges.flatMap((change) =>
      change.kind === 'deleteStory' ? [change.storyOptionId] : [],
    );
    const pendingOperations =
      await localStore.pendingOperationRepository.listByProject(pjcode);
    const localStories = await localStore.storyRepository.listByProject(pjcode);
    const offlineStoryOptionIdsToDelete = offlineStoryOptionIdsNoLongerPending(
      localStories,
      pendingOperations,
    );
    const reconciledUpsertedItems = reconcileProjectItemsWithServer(
      upsertedItems,
      pendingOperations,
    );
    const upsertedItemCount = result.entries.filter(
      (entry) => entry.change.kind === 'upsert',
    ).length;
    const deletedProjectItemCount = result.entries.filter(
      (entry) => entry.change.kind === 'delete',
    ).length;
    await localStore.syncPatchRepository.applySyncPatch(pjcode, {
      project,
      upserts: reconciledUpsertedItems,
      deletedProjectItemIds,
      storyUpserts,
      deletedStoryOptionIds: [
        ...deletedStoryOptionIds,
        ...offlineStoryOptionIdsToDelete,
      ],
      cursor: {
        pjcode,
        revision: result.latestRevision,
        lastFullSyncAt: cursor?.lastFullSyncAt ?? null,
      },
    });
    return {
      kind: 'applied',
      revision: result.latestRevision,
      upsertedCount: upsertedItemCount,
      deletedCount: deletedProjectItemCount,
    };
  };
