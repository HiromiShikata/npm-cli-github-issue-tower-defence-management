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

export const createRepositoryByTokenAndCacheKeyBuilder = <Repository>({
  startupCacheKey,
  startupToken,
  startupRepository,
  buildRepository,
}: {
  startupCacheKey: string;
  startupToken: string;
  startupRepository: Repository;
  buildRepository: (githubToken: string, cacheKey: string) => Repository;
}): ((githubToken: string, cacheKey: string) => Repository) => {
  const repositoryByTokenAndCacheKey = new Map<string, Repository>([
    [JSON.stringify([startupToken, startupCacheKey]), startupRepository],
  ]);
  return (githubToken: string, cacheKey: string): Repository => {
    const repositoryKey = JSON.stringify([githubToken, cacheKey]);
    const alreadyBuilt = repositoryByTokenAndCacheKey.get(repositoryKey);
    if (alreadyBuilt !== undefined) {
      return alreadyBuilt;
    }
    const built = buildRepository(githubToken, cacheKey);
    repositoryByTokenAndCacheKey.set(repositoryKey, built);
    return built;
  };
};
