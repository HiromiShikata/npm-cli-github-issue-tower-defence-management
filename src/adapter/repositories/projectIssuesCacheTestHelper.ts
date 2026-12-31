import { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import { ProjectIssuesCacheDependencies } from './ProjectIssuesCacheRepository';

type CacheStorageBase = Pick<
  LocalStorageCacheRepository,
  'getSingle' | 'setSingle' | 'withLock'
>;

type PendingPatchStore = Pick<
  ProjectIssuesCacheDependencies,
  'appendPendingPatch' | 'listPendingPatches' | 'removePendingPatches'
>;

export const createInMemoryPendingPatchStore = (): PendingPatchStore => {
  const pendingByKey = new Map<string, Map<string, unknown>>();
  let sequence = 0;
  const patchesOf = (key: string): Map<string, unknown> => {
    const existing = pendingByKey.get(key);
    if (existing !== undefined) return existing;
    const created = new Map<string, unknown>();
    pendingByKey.set(key, created);
    return created;
  };
  return {
    appendPendingPatch: async (key, payload) => {
      sequence += 1;
      const fileName = `${String(sequence).padStart(10, '0')}.json`;
      patchesOf(key).set(fileName, payload);
      return fileName;
    },
    listPendingPatches: async (key) =>
      [...patchesOf(key).entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([fileName, payload]) => ({ fileName, payload })),
    removePendingPatches: async (key, fileNames) => {
      for (const fileName of fileNames) patchesOf(key).delete(fileName);
    },
  };
};

export const withInMemoryPendingPatches = (
  base: CacheStorageBase &
    Partial<Pick<LocalStorageCacheRepository, 'getSingleFingerprint'>>,
): ProjectIssuesCacheDependencies => ({
  getSingle: base.getSingle,
  getSingleFingerprint: base.getSingleFingerprint ?? (async () => null),
  setSingle: base.setSingle,
  withLock: base.withLock,
  ...createInMemoryPendingPatchStore(),
});
