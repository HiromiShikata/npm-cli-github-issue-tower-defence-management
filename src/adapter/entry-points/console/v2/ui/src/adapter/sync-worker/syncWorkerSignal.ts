export type SyncWorkerSignal =
  { kind: 'online' } | { kind: 'visibleAgain' } | { kind: 'operationQueued' };
export type SyncWorkerSignalSource = {
  subscribe: (handler: (signal: SyncWorkerSignal) => void) => () => void;
};
export type SyncWorkerTimer = {
  every: (intervalMilliseconds: number, handler: () => void) => () => void;
};

export const parseSyncWorkerSignal = (
  value: unknown,
): SyncWorkerSignal | null => {
  if (typeof value !== 'object' || value === null || !('kind' in value))
    return null;
  const kind = value.kind;
  if (
    kind === 'online' ||
    kind === 'visibleAgain' ||
    kind === 'operationQueued'
  )
    return { kind };
  return null;
};

type ScopeEvent = { data?: unknown };
type SyncWorkerScope = {
  addEventListener: (
    type: 'online' | 'message',
    handler: (event: ScopeEvent) => void,
  ) => void;
  removeEventListener: (
    type: 'online' | 'message',
    handler: (event: ScopeEvent) => void,
  ) => void;
};

export const createScopeSyncWorkerSignalSource = (
  scope: SyncWorkerScope,
): SyncWorkerSignalSource => ({
  subscribe: (handler) => {
    const onlineHandler = () => handler({ kind: 'online' });
    const messageHandler = (event: ScopeEvent) => {
      const signal = parseSyncWorkerSignal(event.data);
      if (signal) handler(signal);
    };
    scope.addEventListener('online', onlineHandler);
    scope.addEventListener('message', messageHandler);
    return () => {
      scope.removeEventListener('online', onlineHandler);
      scope.removeEventListener('message', messageHandler);
    };
  },
});

export const combineSyncWorkerSignalSources = (
  sources: readonly SyncWorkerSignalSource[],
): SyncWorkerSignalSource => ({
  subscribe: (handler) => {
    const unsubscribes = sources.map((source) => source.subscribe(handler));
    return () => {
      unsubscribes.forEach((unsubscribe) => {
        unsubscribe();
      });
    };
  },
});

type VisibilityDocument = {
  visibilityState: string;
  addEventListener: (type: 'visibilitychange', handler: () => void) => void;
};
type SyncWorkerMessageTarget = {
  postMessage: (message: SyncWorkerSignal) => void;
};

export const forwardVisibleAgainToSyncWorker = (
  documentLike: VisibilityDocument,
  worker: SyncWorkerMessageTarget,
): void => {
  documentLike.addEventListener('visibilitychange', () => {
    if (documentLike.visibilityState === 'visible')
      worker.postMessage({ kind: 'visibleAgain' });
  });
};
