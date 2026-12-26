import type { ScreenData } from '../../usecase/screenData';

type ScreenSnapshotSaveListener = (screen: ScreenData) => void;

const listeners = new Set<ScreenSnapshotSaveListener>();

export const screenSnapshotSaveSubscribe = (
  listener: ScreenSnapshotSaveListener,
): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const screenSnapshotSaveNotify = (screen: ScreenData): void => {
  for (const listener of listeners) listener(screen);
};
