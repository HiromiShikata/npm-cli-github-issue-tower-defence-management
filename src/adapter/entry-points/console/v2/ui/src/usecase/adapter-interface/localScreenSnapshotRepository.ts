import type { ScreenData } from '../screenData';
export type ScreenDataSnapshot =
  ScreenData | Omit<ScreenData, 'rejectedOperationCount'>;
export type LocalScreenSnapshotRepository = {
  load: (screenUrl: string) => Promise<ScreenData | undefined>;
  save: (screen: ScreenDataSnapshot) => Promise<void>;
};
