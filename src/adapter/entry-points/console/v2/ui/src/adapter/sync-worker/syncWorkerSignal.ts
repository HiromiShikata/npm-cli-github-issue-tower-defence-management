export type SyncWorkerSignal = { kind: 'online' } | { kind: 'visibleAgain' };
export type SyncWorkerSignalSource = {
  subscribe: (handler: (signal: SyncWorkerSignal) => void) => () => void;
};
export type SyncWorkerTimer = {
  every: (intervalMilliseconds: number, handler: () => void) => () => void;
};
