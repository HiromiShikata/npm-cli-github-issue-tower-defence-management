import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ScreenData } from './screenData';
export type ScreenSnapshotReadDependencies = {
  localStore: LocalStoreRepositories;
};
export type ScreenSnapshotReadResult =
  | { kind: 'pinned'; screen: ScreenData }
  | { kind: 'notPinned'; screenUrl: string };
export const screenSnapshotRead =
  ({ localStore }: ScreenSnapshotReadDependencies) =>
  async (screenUrl: string): Promise<ScreenSnapshotReadResult> => {
    const screen = await localStore.screenSnapshotRepository.load(screenUrl);
    return screen
      ? { kind: 'pinned', screen }
      : { kind: 'notPinned', screenUrl };
  };
