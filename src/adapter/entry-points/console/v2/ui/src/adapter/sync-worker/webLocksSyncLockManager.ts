import type { SyncLockManager } from '../../usecase/adapter-interface/syncLockManager';

export type WebLocksLike = {
  request: (name: string, callback: () => Promise<void>) => Promise<void>;
};

export const createWebLocksSyncLockManager = (
  locks: WebLocksLike,
): SyncLockManager => ({
  runExclusively: (lockName, task) => locks.request(lockName, () => task()),
});
