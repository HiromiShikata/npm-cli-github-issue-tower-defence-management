import type { ScreenData } from '../screenData';
export type LocalScreenSnapshotRepository = {
  load: (screenUrl: string) => Promise<ScreenData | undefined>;
  save: (screen: ScreenData) => Promise<void>;
};
