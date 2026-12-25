import { inboundGithubRepositories } from './inboundOperations';
import * as githubAppTokenMinter from './githubAppTokenMinter';
import { ApiV3IssueRepository } from '../../repositories/issue/ApiV3IssueRepository';
import { RestIssueRepository } from '../../repositories/issue/RestIssueRepository';
import { GraphqlProjectItemRepository } from '../../repositories/issue/GraphqlProjectItemRepository';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import { GraphqlProjectRepository } from '../../repositories/GraphqlProjectRepository';
import type { ReadTokenSource } from '../../repositories/BaseGitHubRepository';

jest.mock('../../repositories/LocalStorageRepository');
jest.mock('../../repositories/LocalStorageCacheRepository');
jest.mock('../../repositories/GraphqlProjectRepository');
jest.mock('../../repositories/SystemDateRepository');
jest.mock('../../repositories/issue/ApiV3IssueRepository');
jest.mock('../../repositories/issue/RestIssueRepository');
jest.mock('../../repositories/issue/GraphqlProjectItemRepository');
jest.mock('../../repositories/issue/ApiV3CheerioRestIssueRepository');

const isReadTokenSource = (value: unknown): value is ReadTokenSource =>
  typeof value === 'function';

const readTokenSourcesOf = (constructorCalls: unknown[][]): ReadTokenSource[] =>
  constructorCalls.flatMap((args) => args.filter(isReadTokenSource));

describe('inboundGithubRepositories read token', () => {
  const originalGhToken = process.env.GH_TOKEN;
  let mintSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GH_TOKEN = 'manager-token';
    mintSpy = jest
      .spyOn(githubAppTokenMinter, 'mintReadOnlyTokensFromKeyPaths')
      .mockResolvedValue([]);
  });

  afterEach(() => {
    mintSpy.mockRestore();
    if (originalGhToken === undefined) {
      delete process.env.GH_TOKEN;
    } else {
      process.env.GH_TOKEN = originalGhToken;
    }
  });

  it('builds every GitHub repository with the manager token and mints no App token when no App key is configured', () => {
    inboundGithubRepositories();

    expect(ApiV3IssueRepository).toHaveBeenCalledWith(
      expect.anything(),
      'manager-token',
    );
    expect(RestIssueRepository).toHaveBeenCalledWith(
      expect.anything(),
      'manager-token',
    );
    expect(GraphqlProjectItemRepository).toHaveBeenCalledWith(
      expect.anything(),
      'manager-token',
    );
    expect(GraphqlProjectRepository).toHaveBeenCalledWith(
      expect.anything(),
      'manager-token',
      expect.anything(),
    );
    expect(
      jest.mocked(ApiV3CheerioRestIssueRepository).mock.calls[0],
    ).toContain('manager-token');
    expect(mintSpy).not.toHaveBeenCalled();
  });

  it('hands the issue, PR and comment REST constructors one App read token source that yields the minted App tokens', async () => {
    const appPrivateKeyPaths = ['/keys/app-a-private-key.pem'];
    mintSpy.mockResolvedValue(['app-a']);

    inboundGithubRepositories(
      githubAppTokenMinter.createGithubAppReadTokenSource(appPrivateKeyPaths),
    );

    for (const MockedClass of [
      jest.mocked(ApiV3IssueRepository),
      jest.mocked(RestIssueRepository),
      jest.mocked(ApiV3CheerioRestIssueRepository),
    ]) {
      const readTokenSources = readTokenSourcesOf(MockedClass.mock.calls);
      expect(readTokenSources).toHaveLength(1);
      expect(
        await Promise.all(
          readTokenSources.map((readTokenSource) => readTokenSource()),
        ),
      ).toEqual([['app-a']]);
    }
    expect(mintSpy).toHaveBeenCalledWith(appPrivateKeyPaths);
  });
});
