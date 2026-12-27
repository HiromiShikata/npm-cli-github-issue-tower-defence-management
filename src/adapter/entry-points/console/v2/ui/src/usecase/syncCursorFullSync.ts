import { isSyncCursorFullSyncDue } from '../domain/SyncCursor';
import { reconcileProjectItemsWithServer } from '../domain/SyncReconciliation';
import type { Clock } from './adapter-interface/clock';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ServerGateway } from './adapter-interface/serverGateway';
export type SyncCursorFullSyncInput = {
  pjcode: string;
  trigger: 'whenDue' | 'forced';
};
export type SyncCursorFullSyncDependencies = {
  localStore: LocalStoreRepositories;
  serverGateway: ServerGateway;
  clock: Clock;
};
export type SyncCursorFullSyncResult =
  | { kind: 'skipped' }
  | {
      kind: 'synced';
      revision: number;
      projectItemCount: number;
      generatedAt?: string;
    }
  | { kind: 'unknownProject' };
export const syncCursorFullSync =
  ({ localStore, serverGateway, clock }: SyncCursorFullSyncDependencies) =>
  async ({
    pjcode,
    trigger,
  }: SyncCursorFullSyncInput): Promise<SyncCursorFullSyncResult> => {
    const cursor = await localStore.syncCursorRepository.load(pjcode);
    const now = clock.now();
    if (
      trigger === 'whenDue' &&
      cursor &&
      !isSyncCursorFullSyncDue(cursor, now)
    )
      return { kind: 'skipped' };
    const result = await serverGateway.readFullSnapshot(pjcode);
    if (result.kind === 'unknownProject') return result;
    const pendingOperations =
      await localStore.pendingOperationRepository.listByProject(pjcode);
    const projectItems = reconcileProjectItemsWithServer(
      result.projectItems,
      pendingOperations,
    );
    await localStore.projectRepository.save(result.project);
    await localStore.storyRepository.replaceAll(pjcode, result.stories);
    await localStore.projectItemRepository.replaceAll(pjcode, projectItems);
    await localStore.syncCursorRepository.save({
      pjcode,
      revision: result.latestRevision,
      lastFullSyncAt: clock.now(),
    });
    return {
      kind: 'synced',
      revision: result.latestRevision,
      projectItemCount: projectItems.length,
      ...(result.generatedAt === undefined
        ? {}
        : { generatedAt: result.generatedAt }),
    };
  };
