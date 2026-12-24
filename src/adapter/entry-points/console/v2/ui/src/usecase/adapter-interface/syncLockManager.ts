export type SyncLockManager = {
  runExclusively: (
    lockName: string,
    task: () => Promise<void>,
  ) => Promise<void>;
};
