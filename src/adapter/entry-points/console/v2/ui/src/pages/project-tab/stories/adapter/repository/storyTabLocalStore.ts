import type { DexieLocalStore } from '../../../../../adapter/repository/dexieLocalStore';

export const createReusableStoryTabLocalStore = (
  open: () => Promise<DexieLocalStore>,
): (() => Promise<DexieLocalStore>) => {
  let opened: Promise<DexieLocalStore> | undefined;
  return () => {
    opened ??= open().catch((error: unknown) => {
      opened = undefined;
      throw error;
    });
    return opened;
  };
};
