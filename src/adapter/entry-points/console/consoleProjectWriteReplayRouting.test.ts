import { createConsoleProjectRepositoryByUrlResolver } from './consoleGithubTokenResolver';
import { createQueuedWriteTargetResolver } from './consoleRateLimitWriteRouting';

type BoardRepository = { updateStoryList: jest.Mock };

describe('a queued story list write replays against the board of its project URL', () => {
  it('resolves the replayed write to the repository built with the cache key of that URL', async () => {
    const otherUrl = 'https://github.com/orgs/acme/projects/2';
    const repositoryByCacheKey: Record<string, BoardRepository> = {};
    const resolveProjectRepository =
      createConsoleProjectRepositoryByUrlResolver<BoardRepository>({
        resolveCacheKeyForProjectUrl: (projectUrl: string) =>
          projectUrl === otherUrl ? 'other' : 'startup',
        resolveGithubToken: () => 'token-a',
        resolveGithubTokenByProjectUrl: () => 'token-a',
        resolveTokenCandidates: () => ['token-a'],
        buildProjectRepositoryForTokenAndCacheKey: (
          _githubToken: string,
          cacheKey: string,
        ) => {
          const repository: BoardRepository = {
            updateStoryList: jest.fn().mockResolvedValue([]),
          };
          repositoryByCacheKey[cacheKey] = repository;
          return repository;
        },
      });
    const resolveQueuedTarget = createQueuedWriteTargetResolver({
      resolveProjectTarget: (projectUrl: string) =>
        resolveProjectRepository(projectUrl),
      resolveRepositoryTarget: () => undefined,
      projectMethodNames: ['updateStoryList'],
      repositoryMethodNames: [],
    });

    const replayed = resolveQueuedTarget(otherUrl);
    await replayed?.updateStoryList('PVT_story_field', []);

    expect(repositoryByCacheKey.other?.updateStoryList).toHaveBeenCalledWith(
      'PVT_story_field',
      [],
    );
    expect(repositoryByCacheKey.startup).toBeUndefined();
  });
});
