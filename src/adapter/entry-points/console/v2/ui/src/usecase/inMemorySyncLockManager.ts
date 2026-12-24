import type { SyncLockManager } from './adapter-interface/syncLockManager';

export const createInMemorySyncLockManager = (): SyncLockManager => {
  const tails = new Map<string, Promise<void>>();
  return {
    runExclusively: async (lockName, task) => {
      const previous = tails.get(lockName) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      tails.set(
        lockName,
        previous.then(() => current),
      );
      await previous;
      try {
        await task();
      } finally {
        release();
        if (tails.get(lockName) === current) tails.delete(lockName);
      }
    },
  };
};
