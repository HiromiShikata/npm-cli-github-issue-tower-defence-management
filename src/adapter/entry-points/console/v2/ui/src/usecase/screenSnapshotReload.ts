import {
  advanceScreenSnapshot,
  pinScreenSnapshot,
} from '../domain/ScreenSnapshot';
import type { Clock } from './adapter-interface/clock';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import { type ScreenData, screenDataBuild } from './screenData';
import { screenItemDetailLoad } from './screenItemDetailLoad';
export type ScreenSnapshotReloadDependencies = {
  localStore: LocalStoreRepositories;
  clock: Clock;
};
export type ScreenSnapshotReloadResult =
  | { kind: 'reloaded'; screen: ScreenData }
  | { kind: 'projectNotCached'; pjcode: string };
export const screenSnapshotReload =
  ({ localStore, clock }: ScreenSnapshotReloadDependencies) =>
  async ({
    pjcode,
    screenUrl,
    itemDetailProjectItemId,
  }: {
    pjcode: string;
    screenUrl: string;
    itemDetailProjectItemId?: string;
  }): Promise<ScreenSnapshotReloadResult> => {
    const project = await localStore.projectRepository.load(pjcode);
    if (!project) return { kind: 'projectNotCached', pjcode };
    const now = clock.now();
    const latestRevision =
      (await localStore.syncCursorRepository.load(pjcode))?.revision ?? 0;
    const storedScreen =
      await localStore.screenSnapshotRepository.load(screenUrl);
    const baseSnapshot =
      storedScreen?.snapshot ??
      pinScreenSnapshot(screenUrl, latestRevision, now);
    const snapshot = advanceScreenSnapshot(
      baseSnapshot,
      'Reload',
      latestRevision,
      now,
    );
    const stories = await localStore.storyRepository.listByProject(pjcode);
    const items = await localStore.projectItemRepository.listByProject(pjcode);
    const pendingOperations =
      await localStore.pendingOperationRepository.listByProject(pjcode);
    const itemDetail = itemDetailProjectItemId
      ? await screenItemDetailLoad(localStore)(itemDetailProjectItemId)
      : undefined;
    const screen = screenDataBuild(
      snapshot,
      project,
      stories,
      items,
      pendingOperations,
      itemDetail,
      project.defaultNameWithOwner,
    );
    await localStore.screenSnapshotRepository.save(screen);
    return { kind: 'reloaded', screen };
  };
