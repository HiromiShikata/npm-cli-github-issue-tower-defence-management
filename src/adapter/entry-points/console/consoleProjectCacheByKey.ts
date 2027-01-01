import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../../repositories/LocalStorageRepository';

export const createProjectCacheRepositoryByCacheKeyResolver = ({
  localStorageRepository,
  cacheDirectoryOf,
  startupCacheKey,
  startupCache,
}: {
  localStorageRepository: LocalStorageRepository;
  cacheDirectoryOf: (cacheKey: string) => string;
  startupCacheKey: string;
  startupCache: LocalStorageCacheRepository;
}): ((cacheKey: string) => LocalStorageCacheRepository) => {
  const cacheByKey = new Map<string, LocalStorageCacheRepository>([
    [startupCacheKey, startupCache],
  ]);
  return (cacheKey: string): LocalStorageCacheRepository => {
    const alreadyBuilt = cacheByKey.get(cacheKey);
    if (alreadyBuilt !== undefined) {
      return alreadyBuilt;
    }
    const built = new LocalStorageCacheRepository(
      localStorageRepository,
      cacheDirectoryOf(cacheKey),
    );
    cacheByKey.set(cacheKey, built);
    return built;
  };
};
