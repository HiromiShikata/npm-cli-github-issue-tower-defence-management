export type PersistentSubmitEntry = {
  id: string;
  failedReason?: string;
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
};

export type PersistentSubmitFlushOutcome = 'drained' | 'offline';

export type PersistentSubmitQueue<T extends PersistentSubmitEntry> = {
  enqueue: (entry: T) => void;
  flush: () => Promise<PersistentSubmitFlushOutcome>;
  snapshot: () => T[];
};

const isPending = (entry: PersistentSubmitEntry): boolean =>
  entry.failedReason === undefined;

// Every write re-reads the store first, so an entry enqueued while a send is
// in flight is never overwritten by the removal or failure marking of an
// earlier entry.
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
  const { store, deliver, isNetworkFailure, describeFailure } = options;
  let activeFlush: Promise<PersistentSubmitFlushOutcome> | null = null;

  const runFlush = async (): Promise<PersistentSubmitFlushOutcome> => {
    for (;;) {
      const next = store.load().find(isPending);
      if (next === undefined) return 'drained';
      try {
        await deliver(next);
      } catch (cause: unknown) {
        if (isNetworkFailure(cause)) return 'offline';
        const reason = describeFailure(cause);
        updateEntry(store, next.id, (entry) => ({
          ...entry,
          failedReason: reason,
        }));
        continue;
      }
      updateEntry(store, next.id, () => null);
    }
  };

  return {
    enqueue: (entry: T): void => {
      store.save([...store.load(), entry]);
    },
    flush: (): Promise<PersistentSubmitFlushOutcome> => {
      if (activeFlush === null) {
        activeFlush = runFlush().finally(() => {
          activeFlush = null;
        });
      }
      return activeFlush;
    },
    snapshot: (): T[] => store.load(),
  };
};
