export type LocalDataCopyKeyValueStore = {
  get: (key: string) => string | null;
  set: (key: string, value: string) => void;
};

export type LocalDataCopySnapshot<T> = {
  value: T;
  savedAt: string;
};

export type LocalDataCopy = {
  // Fetches a fresh value and replaces the stored copy only after the fetch
  // and serialisation both succeed. Any failure leaves the previous copy as is
  // and rethrows the cause so the caller sees it.
  refresh: <T>(key: string, fetchValue: () => Promise<T>) => Promise<T>;
  read: <T>(key: string) => LocalDataCopySnapshot<T> | null;
};

export const createLocalDataCopy = (options: {
  store: LocalDataCopyKeyValueStore;
  now: () => Date;
}): LocalDataCopy => {
  const { store, now } = options;
  return {
    refresh: async <T>(key: string, fetchValue: () => Promise<T>): Promise<T> => {
      const value = await fetchValue();
      const serialized = JSON.stringify({
        value,
        savedAt: now().toISOString(),
      });
      store.set(key, serialized);
      return value;
    },
    read: <T>(key: string): LocalDataCopySnapshot<T> | null => {
      const raw = store.get(key);
      if (raw === null) return null;
      try {
        return JSON.parse(raw) as LocalDataCopySnapshot<T>;
      } catch (cause: unknown) {
        throw new Error(`Local data copy for "${key}" is corrupted`, { cause });
      }
    },
  };
};

export const createLocalStorageKeyValueStore = (
  storage: Pick<Storage, 'getItem' | 'setItem'>,
): LocalDataCopyKeyValueStore => ({
  get: (key) => storage.getItem(key),
  set: (key, value) => {
    storage.setItem(key, value);
  },
});
