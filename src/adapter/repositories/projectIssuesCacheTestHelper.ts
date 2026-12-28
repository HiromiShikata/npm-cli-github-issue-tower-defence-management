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

// An in-memory stand-in for the pending-patch directory of one cache key set.
// Each store is independent, as each on-disk cache directory is.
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
      patchesOf(key).set(`${String(sequence).padStart(10, '0')}.json`, payload);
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

// Adds in-memory pending-patch methods to a test double that implements only
// getSingle, setSingle and withLock. tryWithLock always acquires through the
// base withLock, so it queues behind a holder instead of reporting not acquired.
export const withInMemoryPendingPatches = (
  base: CacheStorageBase,
): ProjectIssuesCacheDependencies => ({
  getSingle: base.getSingle,
  setSingle: base.setSingle,
  withLock: base.withLock,
  tryWithLock: async (key, fn) => ({
    acquired: true,
    value: await base.withLock(key, fn),
  }),
  ...createInMemoryPendingPatchStore(),
});
