import { mock } from 'jest-mock-extended';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { createProjectCacheRepositoryByCacheKeyResolver } from './consoleProjectCacheByKey';

describe('createProjectCacheRepositoryByCacheKeyResolver', () => {
  it('returns the start-up cache for the start-up key, and one cache per other key that writes under that key directory', async () => {
    const localStorageRepository = mock<LocalStorageRepository>();
    const startupCache = new LocalStorageCacheRepository(
      localStorageRepository,
      '/cache/startup',
    );
    const resolve = createProjectCacheRepositoryByCacheKeyResolver({
      localStorageRepository,
      cacheDirectoryOf: (cacheKey: string) => `/cache/${cacheKey}`,
      startupCacheKey: 'startup',
      startupCache,
    });

    expect(resolve('startup')).toBe(startupCache);
    expect(resolve('other')).toBe(resolve('other'));
    expect(resolve('other')).not.toBe(startupCache);

    await resolve('other').set('latest', { value: 1 });
    const writtenPaths = localStorageRepository.write.mock.calls.map(
      ([path]) => path,
    );
    expect(writtenPaths.length).toBeGreaterThan(0);
    expect(writtenPaths.every((path) => path.startsWith('/cache/other/'))).toBe(
      true,
    );
  });
});
