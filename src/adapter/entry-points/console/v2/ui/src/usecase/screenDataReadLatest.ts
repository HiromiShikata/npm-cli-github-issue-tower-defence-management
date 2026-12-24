import { pinScreenSnapshot } from '../domain/ScreenSnapshot';
import type { Clock } from './adapter-interface/clock';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import { type ScreenData, screenDataBuild } from './screenData';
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
  }: {
    pjcode: string;
    screenUrl: string;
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
    const screen = screenDataBuild(
      snapshot,
      project,
      stories,
      items,
      pendingOperations,
    );
    await localStore.screenSnapshotRepository.save(screen);
    return { kind: 'read', screen };
  };
