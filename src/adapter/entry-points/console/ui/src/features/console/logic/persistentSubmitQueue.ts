export type PersistentSubmitEntry = {
  id: string;
  failedReason?: string;
  definitiveRefusal?: boolean;
};

export type PersistentSubmitQueueStore<T extends PersistentSubmitEntry> = {
  load: () => T[];
  save: (entries: T[]) => void;
};

export type PersistentSubmitQueueOptions<T extends PersistentSubmitEntry> = {
  store: PersistentSubmitQueueStore<T>;
  deliver: (entry: T) => Promise<void>;
  isNetworkFailure: (cause: unknown) => boolean;
  describeFailure: (cause: unknown) => string;
  isDefinitiveRefusal?: (cause: unknown) => boolean;
  isDeferral?: (cause: unknown) => boolean;
};

export type PersistentSubmitFlushOutcome = 'drained' | 'offline';

export type PersistentSubmitFailureKind = 'rejected' | 'network';

export type PersistentSubmitFlushOptions<T extends PersistentSubmitEntry> = {
  onDelivered?: (entry: T) => void;
  onDeferred?: (entry: T, cause: unknown) => void;
  onFailed?: (
    entry: T,
    cause: unknown,
    kind: PersistentSubmitFailureKind,
  ) => void;
};

export type PersistentSubmitQueue<T extends PersistentSubmitEntry> = {
  enqueue: (entry: T) => void;
  flush: (
    options?: PersistentSubmitFlushOptions<T>,
  ) => Promise<PersistentSubmitFlushOutcome>;
  snapshot: () => T[];
};

const isPending = (entry: PersistentSubmitEntry): boolean =>
  entry.failedReason === undefined;

export const deliveryKeyOf = (entry: PersistentSubmitEntry): string => {
  if (
    'projectItemId' in entry &&
    typeof entry.projectItemId === 'string' &&
    entry.projectItemId.length > 0
  ) {
    return entry.projectItemId;
  }
  if (
    'apiPath' in entry &&
    typeof entry.apiPath === 'string' &&
    /^\/api\/(addstory|deletestory|renamestory|reorderstory|sortstoriesbycolor|storycolor|storydescription)$/.test(
      entry.apiPath,
    )
  ) {
    const requestBody = 'requestBody' in entry ? entry.requestBody : null;
    const pjcode =
      typeof requestBody === 'object' &&
      requestBody !== null &&
      'pjcode' in requestBody &&
      typeof requestBody.pjcode === 'string'
        ? requestBody.pjcode
        : '';
    const lane =
      entry.apiPath === '/api/reorderstory' ? 'story-order' : 'story';
    return pjcode.length > 0 ? `${lane}:${pjcode}` : lane;
  }
  if (
    'apiPath' in entry &&
    (entry.apiPath === '/api/createissue' ||
      entry.apiPath === '/console-create-task-with-attachments')
  )
    return entry.id;
  if (
    'itemUrl' in entry &&
    typeof entry.itemUrl === 'string' &&
    entry.itemUrl.length > 0
  ) {
    return `url:${entry.itemUrl}`;
  }
  if ('url' in entry && typeof entry.url === 'string' && entry.url.length > 0) {
    return `url:${entry.url}`;
  }
  if (!('apiPath' in entry)) return 'story';
  return entry.id;
};

const updateEntry = <T extends PersistentSubmitEntry>(
  store: PersistentSubmitQueueStore<T>,
  id: string,
  change: (entry: T) => T | null,
): void => {
  const next: T[] = [];
  for (const entry of store.load()) {
    if (entry.id !== id) {
      next.push(entry);
      continue;
    }
    const changed = change(entry);
    if (changed !== null) next.push(changed);
  }
  store.save(next);
};

export const createPersistentSubmitQueue = <T extends PersistentSubmitEntry>(
  options: PersistentSubmitQueueOptions<T>,
): PersistentSubmitQueue<T> => {
  const {
    store,
    deliver,
    isNetworkFailure,
    describeFailure,
    isDefinitiveRefusal,
    isDeferral,
  } = options;
  let activeFlush: Promise<PersistentSubmitFlushOutcome> | null = null;
  let startActiveFlush: (() => void) | null = null;

  const runFlush = async (
    listeners: PersistentSubmitFlushOptions<T>,
  ): Promise<PersistentSubmitFlushOutcome> => {
    const deferredIds = new Set<string>();
    const runLane = async (key: string): Promise<'drained' | 'offline'> => {
      for (;;) {
        const next = store
          .load()
          .find(
            (entry) =>
              isPending(entry) &&
              deliveryKeyOf(entry) === key &&
              !deferredIds.has(entry.id),
          );
        if (next === undefined) return 'drained';
        try {
          await deliver(next);
        } catch (cause: unknown) {
          if (!store.load().some((entry) => entry.id === next.id)) continue;
          if (isDeferral?.(cause) === true) {
            deferredIds.add(next.id);
            listeners.onDeferred?.(next, cause);
            continue;
          }
          if (isNetworkFailure(cause)) {
            listeners.onFailed?.(next, cause, 'network');
            return 'offline';
          }
          const reason = describeFailure(cause);
          updateEntry(store, next.id, (entry) => ({
            ...entry,
            failedReason: reason,
            ...(isDefinitiveRefusal?.(cause) === true
              ? { definitiveRefusal: true }
              : {}),
          }));
          listeners.onFailed?.(next, cause, 'rejected');
          continue;
        }
        updateEntry(store, next.id, () => null);
        listeners.onDelivered?.(next);
      }
    };
    const activeKeys = new Set<string>();
    let offline = false;
    let laneFailure: unknown = null;
    let resolveFlush: ((outcome: PersistentSubmitFlushOutcome) => void) | null =
      null;
    let rejectFlush: ((cause: unknown) => void) | null = null;
    const completeLane = (
      key: string,
      outcome: 'drained' | 'offline',
      cause: unknown = null,
    ): void => {
      activeKeys.delete(key);
      if (cause !== null && laneFailure === null) laneFailure = cause;
      if (outcome === 'offline') offline = true;
      if (laneFailure === null && !offline) startAvailableLanes();
      if (activeKeys.size !== 0) return;
      if (laneFailure !== null) {
        rejectFlush?.(laneFailure);
        rejectFlush = null;
        resolveFlush = null;
        return;
      }
      const pending = store
        .load()
        .some((entry) => isPending(entry) && !deferredIds.has(entry.id));
      if (offline || !pending) {
        resolveFlush?.(offline ? 'offline' : 'drained');
        resolveFlush = null;
        rejectFlush = null;
      }
    };
    const startAvailableLanes = (): void => {
      if (laneFailure !== null || offline) return;
      const keys = [
        ...new Set(
          store
            .load()
            .filter((entry) => isPending(entry) && !deferredIds.has(entry.id))
            .map((entry) => deliveryKeyOf(entry)),
        ),
      ];
      for (const key of keys) {
        if (activeKeys.has(key)) continue;
        activeKeys.add(key);
        void runLane(key).then(
          (outcome) => completeLane(key, outcome),
          (cause: unknown) => completeLane(key, 'offline', cause),
        );
      }
    };
    startActiveFlush = startAvailableLanes;
    return new Promise<PersistentSubmitFlushOutcome>((resolve, reject) => {
      resolveFlush = resolve;
      rejectFlush = reject;
      startAvailableLanes();
      if (activeKeys.size === 0) {
        resolveFlush('drained');
        resolveFlush = null;
        rejectFlush = null;
      }
    }).finally(() => {
      if (startActiveFlush === startAvailableLanes) startActiveFlush = null;
    });
  };

  return {
    enqueue: (entry: T): void => {
      store.save([...store.load(), entry]);
      startActiveFlush?.();
    },
    flush: (
      flushOptions: PersistentSubmitFlushOptions<T> = {},
    ): Promise<PersistentSubmitFlushOutcome> => {
      const previous = activeFlush;
      startActiveFlush?.();
      const run =
        previous === null
          ? runFlush(flushOptions)
          : previous
              .catch(() => 'drained' as const)
              .then(() => runFlush(flushOptions));
      const tracked: Promise<PersistentSubmitFlushOutcome> = run.finally(() => {
        if (activeFlush === tracked) activeFlush = null;
      });
      activeFlush = tracked;
      return tracked;
    },
    snapshot: (): T[] => store.load(),
  };
};
