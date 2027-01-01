import { mock } from 'jest-mock-extended';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import {
  createProjectCacheRepositoryByCacheKeyResolver,
  createRepositoryByTokenAndCacheKeyBuilder,
} from './consoleProjectCacheByKey';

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

describe('createRepositoryByTokenAndCacheKeyBuilder', () => {
  it('returns the start-up repository for the start-up token and key, and builds each other token and key pair once', () => {
    const startupRepository = { name: 'startup' };
    const built: string[] = [];
    const buildFor = createRepositoryByTokenAndCacheKeyBuilder({
      startupCacheKey: 'startup',
      startupToken: 'token-a',
      startupRepository,
      buildRepository: (githubToken: string, cacheKey: string) => {
        built.push(`${cacheKey}:${githubToken}`);
        return { name: `${cacheKey}:${githubToken}` };
      },
    });

    expect(buildFor('token-a', 'startup')).toBe(startupRepository);
    const other = buildFor('token-b', 'other');
    expect(buildFor('token-b', 'other')).toBe(other);
    expect(buildFor('token-a', 'other')).not.toBe(other);
    expect(built).toEqual(['other:token-b', 'other:token-a']);
  });
});
