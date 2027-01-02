import { pinScreenSnapshot } from '../domain/ScreenSnapshot';
import type { Clock } from './adapter-interface/clock';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import { type ScreenData, screenDataBuild } from './screenData';
import { screenItemDetailLoad } from './screenItemDetailLoad';
export type ScreenDataReadLatestDependencies = {
  localStore: LocalStoreRepositories;
  clock: Clock;
};
export type ScreenDataReadLatestResult =
  | { kind: 'read'; screen: ScreenData }
  | { kind: 'projectNotCached'; pjcode: string };
export const screenDataReadLatest =
  ({ localStore, clock }: ScreenDataReadLatestDependencies) =>
  async ({
    pjcode,
    screenUrl,
    itemDetailProjectItemId,
  }: {
    pjcode: string;
    screenUrl: string;
    itemDetailProjectItemId?: string;
  }): Promise<ScreenDataReadLatestResult> => {
    const project = await localStore.projectRepository.load(pjcode);
    if (!project) return { kind: 'projectNotCached', pjcode };
    const latestRevision =
      (await localStore.syncCursorRepository.load(pjcode))?.revision ?? 0;
    const snapshot = pinScreenSnapshot(screenUrl, latestRevision, clock.now());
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
    return { kind: 'read', screen };
  };
