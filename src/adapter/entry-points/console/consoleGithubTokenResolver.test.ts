import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { runWithoutRateLimitWait } from '../../repositories/issue/githubRateLimitWaitPolicy';
import { createReadOnlyTokenRotatingIssueRepository } from './readOnlyTokenRotator';
import {
  createConsoleGithubTokenResolver,
  createConsoleGithubTokenCandidatesResolver,
  createConsoleGithubTokenResolverByProjectUrl,
  createConsoleGithubTokenResolverByItemUrl,
  createConsoleIssueRepositoryResolver,
  createConsoleProjectNameResolver,
  createConsoleProjectRepositoryResolver,
  createConsoleProjectItemRepositoryResolver,
  createConsoleProjectItemRepositoryResolverByConsoleConfig,
  extractProjectOwner,
  extractRepositoryOwner,
  withConsoleGithubTokenFallback,
} from './consoleGithubTokenResolver';

describe('extractProjectOwner', () => {
  it('should return the organization login of an organization project url', () => {
    expect(
      extractProjectOwner('https://github.com/orgs/acme/projects/18'),
    ).toBe('acme');
  });

  it('should return the user login of a user project url', () => {
    expect(
      extractProjectOwner('https://github.com/users/acme-owner/projects/48'),
    ).toBe('acme-owner');
  });

  it('should return null for a url that is not a project url', () => {
    expect(
      extractProjectOwner('https://github.com/acme/acme-repository/issues/178'),
    ).toBeNull();
  });
});

describe('createConsoleProjectRepositoryResolver', () => {
  it('builds the project repository from the token of the owner in the project url', () => {
    const resolve = createConsoleProjectRepositoryResolver<string>(
      (repositoryOwner) => `token-of-${repositoryOwner}`,
      (githubToken) => `repository-with-${githubToken}`,
    );

    expect(resolve('https://github.com/orgs/acme/projects/18')).toBe(
      'repository-with-token-of-acme',
    );
  });

  it('uses the token for the exact normalized project url before owner fallback', () => {
    const resolveGithubToken = createConsoleGithubTokenResolver(
      'default-token',
      {
        first: 'https://github.com/orgs/example-owner/projects/1',
        second: 'https://github.com/orgs/example-owner/projects/2',
      },
      { first: 'token-first', second: 'token-second' },
    );
    const resolve = createConsoleProjectRepositoryResolver<string>(
      resolveGithubToken,
      (githubToken) => `repository-with-${githubToken}`,
      createConsoleGithubTokenResolverByProjectUrl(
        'default-token',
        {
          first: 'https://github.com/orgs/example-owner/projects/1',
          second: 'https://github.com/orgs/example-owner/projects/2',
        },
        { first: 'token-first', second: 'token-second' },
      ),
    );

    expect(resolve('https://github.com/orgs/EXAMPLE-OWNER/projects/2/')).toBe(
      'repository-with-token-second',
    );
  });

  it('throws when the project owner cannot be read from the project url', () => {
    const resolve = createConsoleProjectRepositoryResolver<string>(
      (repositoryOwner) => `token-of-${repositoryOwner}`,
      (githubToken) => `repository-with-${githubToken}`,
    );

    expect(() => resolve('https://github.com/orgs/acme')).toThrow(
      'The project owner cannot be read from the project url: https://github.com/orgs/acme',
    );
  });
});

describe('createConsoleGithubTokenResolverByItemUrl', () => {
  it('returns the token for the owner of the given item url', () => {
    const resolve = createConsoleGithubTokenResolverByItemUrl(
      (repositoryOwner) => `token-of-${repositoryOwner}`,
    );

    expect(
      resolve('https://github.com/acme-labs/acme-portal-mock/issues/178'),
    ).toBe('token-of-acme-labs');
  });

  it('throws when the repository owner cannot be read from the url', () => {
    const resolve = createConsoleGithubTokenResolverByItemUrl(
      (repositoryOwner) => `token-of-${repositoryOwner}`,
    );

    expect(() =>
      resolve('https://github.com/acme-labs/acme-portal-mock'),
    ).toThrow(
      'The repository owner cannot be read from the url: https://github.com/acme-labs/acme-portal-mock',
    );
  });
});

describe('createConsoleIssueRepositoryResolver', () => {
  it('builds the issue repository from the token of the owner in the url', () => {
    const resolve = createConsoleIssueRepositoryResolver<string>(
      (repositoryOwner) => `token-of-${repositoryOwner}`,
      (githubToken) => `repository-with-${githubToken}`,
    );

    expect(
      resolve('https://github.com/acme-labs/acme-portal-mock/issues/178'),
    ).toBe('repository-with-token-of-acme-labs');
  });

  it('throws when the repository owner cannot be read from the url', () => {
    const resolve = createConsoleIssueRepositoryResolver<string>(
      (repositoryOwner) => `token-of-${repositoryOwner}`,
      (githubToken) => `repository-with-${githubToken}`,
    );

    expect(() =>
      resolve('https://github.com/acme-labs/acme-portal-mock'),
    ).toThrow(
      'The repository owner cannot be read from the operated url: https://github.com/acme-labs/acme-portal-mock',
    );
  });
});

describe('extractRepositoryOwner', () => {
  it('should return the owner of an issue url', () => {
    expect(
      extractRepositoryOwner(
        'https://github.com/acme-labs/acme-portal-mock/issues/178',
      ),
    ).toBe('acme-labs');
  });

  it('should return the owner of a pull request url', () => {
    expect(
      extractRepositoryOwner(
        'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/pull/1399',
      ),
    ).toBe('HiromiShikata');
  });

  it('should return null for a url that is not an issue or a pull request', () => {
    expect(
      extractRepositoryOwner('https://github.com/acme-labs/acme-portal-mock'),
    ).toBeNull();
  });
});

describe('createConsoleGithubTokenResolver', () => {
  it('should return the default token when consoleProjectUrls is null', () => {
    const resolve = createConsoleGithubTokenResolver(
      'default-token',
      null,
      null,
    );

    expect(resolve('HiromiShikata')).toBe('default-token');
  });

  it('should return the default token when consoleGithubTokens is null', () => {
    const resolve = createConsoleGithubTokenResolver(
      'default-token',
      { acme: 'https://github.com/orgs/acme-labs/projects/1' },
      null,
    );

    expect(resolve('acme-labs')).toBe('default-token');
  });

  it('should return the token from the map for the matching project owner', () => {
    const resolve = createConsoleGithubTokenResolver(
      'default-token',
      { acme: 'https://github.com/orgs/acme-labs/projects/1' },
      { acme: 'fine-grained-token' },
    );

    expect(resolve('acme-labs')).toBe('fine-grained-token');
  });

  it('should return the example-project token when the example-project project URL owner is example-org', () => {
    const resolve = createConsoleGithubTokenResolver(
      'default-token',
      { 'example-project': 'https://github.com/orgs/example-org/projects/18' },
      { 'example-project': 'example-project-token' },
    );

    expect(resolve('example-org')).toBe('example-project-token');
  });

  it('should keep using the default token for owners that match no project url', () => {
    const resolve = createConsoleGithubTokenResolver(
      'default-token',
      { acme: 'https://github.com/orgs/acme-labs/projects/1' },
      { acme: 'fine-grained-token' },
    );

    expect(resolve('globex-inc')).toBe('default-token');
  });

  it('should cache the resolved token and not re-read the map on subsequent calls for the same owner', () => {
    const tokens: Record<string, string> = { acme: 'fine-grained-token' };
    const resolve = createConsoleGithubTokenResolver(
      'default-token',
      { acme: 'https://github.com/orgs/acme-labs/projects/1' },
      tokens,
    );

    resolve('acme-labs');
    tokens['acme'] = 'updated-token';
    const secondResult = resolve('acme-labs');

    expect(secondResult).toBe('fine-grained-token');
  });

  it('should throw when the matching pjcode has no entry in consoleGithubTokens', () => {
    const resolve = createConsoleGithubTokenResolver(
      'default-token',
      { acme: 'https://github.com/orgs/acme-labs/projects/1' },
      {},
    );

    expect(() => resolve('acme-labs')).toThrow(
      'The GitHub token for pjcode "acme" is not configured: set consoleGithubTokens.acme in the console config file',
    );
  });

  it('should throw when the matching pjcode token value is blank', () => {
    const resolve = createConsoleGithubTokenResolver(
      'default-token',
      { acme: 'https://github.com/orgs/acme-labs/projects/1' },
      { acme: '  \n' },
    );

    expect(() => resolve('acme-labs')).toThrow(
      'The GitHub token for pjcode "acme" is not configured: set consoleGithubTokens.acme in the console config file',
    );
  });

  it('should match the project owner case-insensitively', () => {
    const resolve = createConsoleGithubTokenResolver(
      'default-token',
      { acme: 'https://github.com/orgs/Acme-Labs/projects/1' },
      { acme: 'fine-grained-token' },
    );

    expect(resolve('acme-labs')).toBe('fine-grained-token');
  });

  it('keeps resolving the own token of a repository owner from the console project urls', () => {
    const ownTokenCases: {
      name: string;
      consoleProjectUrls: Record<string, string>;
      consoleGithubTokens: Record<string, string>;
      repositoryOwner: string;
      expectedToken: string;
    }[] = [
      {
        name: 'the first console project wins when two projects share the owner',
        consoleProjectUrls: {
          acme: 'https://github.com/orgs/acme-labs/projects/1',
          acmeSecond: 'https://github.com/orgs/acme-labs/projects/2',
        },
        consoleGithubTokens: {
          acme: 'acme-token',
          acmeSecond: 'acme-second-token',
        },
        repositoryOwner: 'acme-labs',
        expectedToken: 'acme-token',
      },
      {
        name: 'the configured token is trimmed',
        consoleProjectUrls: {
          acme: 'https://github.com/orgs/acme-labs/projects/1',
        },
        consoleGithubTokens: { acme: '  acme-token\n' },
        repositoryOwner: 'acme-labs',
        expectedToken: 'acme-token',
      },
      {
        name: 'a user project url matches its user login',
        consoleProjectUrls: {
          umino: 'https://github.com/users/HiromiShikata/projects/1',
        },
        consoleGithubTokens: { umino: 'umino-token' },
        repositoryOwner: 'HiromiShikata',
        expectedToken: 'umino-token',
      },
      {
        name: 'an uppercase repository owner matches a lowercase project url',
        consoleProjectUrls: {
          acme: 'https://github.com/orgs/acme-labs/projects/1',
        },
        consoleGithubTokens: { acme: 'acme-token' },
        repositoryOwner: 'ACME-LABS',
        expectedToken: 'acme-token',
      },
      {
        name: 'a project url whose owner cannot be read gives the default token',
        consoleProjectUrls: { broken: 'https://github.com/broken-owner' },
        consoleGithubTokens: { broken: 'broken-token' },
        repositoryOwner: 'broken-owner',
        expectedToken: 'default-token',
      },
    ];

    const observed = ownTokenCases.map((ownTokenCase) => ({
      name: ownTokenCase.name,
      token: createConsoleGithubTokenResolver(
        'default-token',
        ownTokenCase.consoleProjectUrls,
        ownTokenCase.consoleGithubTokens,
      )(ownTokenCase.repositoryOwner),
    }));

    expect(observed).toEqual(
      ownTokenCases.map((ownTokenCase) => ({
        name: ownTokenCase.name,
        token: ownTokenCase.expectedToken,
      })),
    );
  });

  it('returns distinct write-token candidates for one owner in project order', () => {
    const resolveCandidates = createConsoleGithubTokenCandidatesResolver(
      'default-token',
      {
        first: 'https://github.com/orgs/acme-labs/projects/1',
        second: 'https://github.com/orgs/acme-labs/projects/2',
        other: 'https://github.com/orgs/other-owner/projects/3',
      },
      {
        first: 'token-first',
        second: 'token-second',
        other: 'token-other',
      },
    );

    expect(resolveCandidates('acme-labs')).toEqual([
      'token-first',
      'token-second',
    ]);
    expect(resolveCandidates('other-owner')).toEqual(['token-other']);
    expect(resolveCandidates('unconfigured-owner')).toEqual(['default-token']);
  });
});

describe('createConsoleProjectNameResolver', () => {
  it('returns the first console project name whose project url owner matches the repository owner case-insensitively, or null when none matches', () => {
    const resolveProjectName = createConsoleProjectNameResolver({
      umino: 'https://github.com/users/HiromiShikata/projects/1',
      acme: 'https://github.com/orgs/acme-labs/projects/2',
      acmeSecond: 'https://github.com/orgs/acme-labs/projects/3',
      broken: 'https://github.com/broken-owner',
    });
    const projectNameCases: {
      repositoryOwner: string;
      expectedProjectName: string | null;
    }[] = [
      { repositoryOwner: 'HiromiShikata', expectedProjectName: 'umino' },
      { repositoryOwner: 'hiromishikata', expectedProjectName: 'umino' },
      { repositoryOwner: 'ACME-LABS', expectedProjectName: 'acme' },
      { repositoryOwner: 'globex', expectedProjectName: null },
      { repositoryOwner: 'broken-owner', expectedProjectName: null },
    ];

    const observed = projectNameCases.map((projectNameCase) => ({
      repositoryOwner: projectNameCase.repositoryOwner,
      projectName: resolveProjectName(projectNameCase.repositoryOwner),
    }));

    expect(observed).toEqual(
      projectNameCases.map((projectNameCase) => ({
        repositoryOwner: projectNameCase.repositoryOwner,
        projectName: projectNameCase.expectedProjectName,
      })),
    );
  });

  it('returns null for every repository owner when the console project urls are not configured', () => {
    const resolveProjectName = createConsoleProjectNameResolver(null);

    expect(
      ['HiromiShikata', 'acme-labs'].map((repositoryOwner) =>
        resolveProjectName(repositoryOwner),
      ),
    ).toEqual([null, null]);
  });
});

describe('withConsoleGithubTokenFallback', () => {
  const owner = 'example-owner';
  const issueUrl = 'https://github.com/example-owner/repository/issues/1';
  const reply = 'Example reply';
  const primaryToken = 'primary-write-token';
  const fallbackToken = 'fallback-write-token';

  const createCandidates = () =>
    createConsoleGithubTokenCandidatesResolver(
      primaryToken,
      {
        primary: 'https://github.com/orgs/example-owner/projects/1',
        fallback: 'https://github.com/orgs/example-owner/projects/2',
      },
      { primary: primaryToken, fallback: fallbackToken },
    );

  it('sends a pressed reply exactly once with the second write token', async () => {
    const primaryWrite = jest
      .fn<Promise<unknown>, [string, string]>()
      .mockRejectedValue(new GitHubRateLimitError('Primary exhausted'));
    const sent = { id: 'sent-comment' };
    const fallbackWrite = jest
      .fn<Promise<unknown>, [string, string]>()
      .mockResolvedValue(sent);
    const build = jest.fn(() => ({ createCommentByUrl: fallbackWrite }));
    const repository = withConsoleGithubTokenFallback(
      { createCommentByUrl: primaryWrite },
      () => primaryToken,
      owner,
      createCandidates(),
      build,
    );

    await expect(
      runWithoutRateLimitWait(() =>
        repository.createCommentByUrl(issueUrl, reply),
      ),
    ).resolves.toBe(sent);
    expect(primaryWrite.mock.calls).toEqual([[issueUrl, reply]]);
    expect(build.mock.calls).toEqual([[fallbackToken]]);
    expect(fallbackWrite.mock.calls).toEqual([[issueUrl, reply]]);
  });

  it('rethrows the error with the earliest reset when all write tokens are exhausted', async () => {
    const later = new GitHubRateLimitError(
      'Primary exhausted',
      '2030-01-01T00:02:00.000Z',
    );
    const earlier = new GitHubRateLimitError(
      'Fallback exhausted',
      '2030-01-01T00:01:00.000Z',
    );
    const primaryWrite = jest
      .fn<Promise<unknown>, [string, string]>()
      .mockRejectedValue(later);
    const fallbackWrite = jest
      .fn<Promise<unknown>, [string, string]>()
      .mockRejectedValue(earlier);
    const repository = withConsoleGithubTokenFallback(
      { createCommentByUrl: primaryWrite },
      () => primaryToken,
      owner,
      createCandidates(),
      () => ({ createCommentByUrl: fallbackWrite }),
    );

    await expect(
      runWithoutRateLimitWait(() =>
        repository.createCommentByUrl(issueUrl, reply),
      ),
    ).rejects.toBe(earlier);
    expect(primaryWrite.mock.calls).toEqual([[issueUrl, reply]]);
    expect(fallbackWrite.mock.calls).toEqual([[issueUrl, reply]]);
  });

  it('returns the original promise and does not try another token outside a pressed operation', async () => {
    const exhausted = new GitHubRateLimitError('Primary exhausted');
    const primaryResult = Promise.reject(exhausted);
    const primaryWrite = jest.fn<Promise<never>, [string, string]>(
      () => primaryResult,
    );
    const resolveCandidates = jest.fn(createCandidates());
    const build = jest.fn(() => ({ createCommentByUrl: primaryWrite }));
    const repository = withConsoleGithubTokenFallback(
      { createCommentByUrl: primaryWrite },
      () => primaryToken,
      owner,
      resolveCandidates,
      build,
    );

    const result = repository.createCommentByUrl(issueUrl, reply);

    await expect(result).rejects.toBe(exhausted);
    expect(result).toBe(primaryResult);
    expect(resolveCandidates).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });

  it('does not send writes with a GitHub App read token even when all write tokens are exhausted', async () => {
    const exhausted = new GitHubRateLimitError('Writes exhausted');
    const primary = mock<IssueRepository>();
    const fallback = mock<IssueRepository>();
    const app = mock<IssueRepository>();
    primary.createCommentByUrl.mockRejectedValue(exhausted);
    fallback.createCommentByUrl.mockRejectedValue(exhausted);
    const readRotatingRepository = createReadOnlyTokenRotatingIssueRepository(
      [app],
      primary,
    );
    const build = jest.fn(() => fallback);
    const repository = withConsoleGithubTokenFallback(
      readRotatingRepository,
      () => primaryToken,
      owner,
      createCandidates(),
      build,
    );

    await expect(
      runWithoutRateLimitWait(() =>
        repository.createCommentByUrl(issueUrl, reply),
      ),
    ).rejects.toBe(exhausted);
    expect(primary.createCommentByUrl.mock.calls).toEqual([[issueUrl, reply]]);
    expect(build.mock.calls).toEqual([[fallbackToken]]);
    expect(fallback.createCommentByUrl.mock.calls).toEqual([[issueUrl, reply]]);
    expect(app.createCommentByUrl).not.toHaveBeenCalled();
  });
});

describe('createConsoleProjectItemRepositoryResolver', () => {
  const acmeProjectUrl = 'https://github.com/orgs/acme/projects/1';
  const otherProjectUrl = 'https://github.com/orgs/other/projects/2';
  const projectUrls = { acme: acmeProjectUrl };
  const githubTokens = { acme: 'acme-token' };
  const resolveGithubToken = createConsoleGithubTokenResolver(
    'default-token',
    projectUrls,
    githubTokens,
  );
  const resolveGithubTokenByProjectUrl =
    createConsoleGithubTokenResolverByProjectUrl(
      'default-token',
      projectUrls,
      githubTokens,
    );
  const resolveTokenCandidates = createConsoleGithubTokenCandidatesResolver(
    'default-token',
    projectUrls,
    githubTokens,
  );

  it.each([
    { projectUrl: acmeProjectUrl, expectedToken: 'acme-token' },
    { projectUrl: otherProjectUrl, expectedToken: 'default-token' },
  ])(
    'builds the item repository with the token of the project url $projectUrl',
    ({ projectUrl, expectedToken }) => {
      const builtTokens: string[] = [];
      const resolve = createConsoleProjectItemRepositoryResolver(
        resolveGithubToken,
        (githubToken: string) => {
          builtTokens.push(githubToken);
          return { readToken: githubToken };
        },
        resolveGithubTokenByProjectUrl,
        resolveTokenCandidates,
      );

      const repository = resolve(projectUrl);

      expect(builtTokens).toEqual([expectedToken]);
      expect(repository.readToken).toBe(expectedToken);
    },
  );
});

describe('createConsoleProjectItemRepositoryResolverByConsoleConfig', () => {
  it('builds the item repository with the token of the configured project that the url names', () => {
    const consoleProjects = {
      acme: 'https://github.com/orgs/acme/projects/1',
      other: 'https://github.com/orgs/other/projects/2',
    };
    const consoleGithubTokens = {
      acme: 'acme-token',
      other: 'other-token',
    };
    const itemRepositoryTokenCases: {
      name: string;
      projectUrl: string;
      expectedToken: string;
    }[] = [
      {
        name: 'the first configured project url reads with its own token',
        projectUrl: 'https://github.com/orgs/acme/projects/1',
        expectedToken: 'acme-token',
      },
      {
        name: 'the second configured project url reads with its own token',
        projectUrl: 'https://github.com/orgs/other/projects/2',
        expectedToken: 'other-token',
      },
      {
        name: 'a project url that no console project configures reads with the default token',
        projectUrl: 'https://github.com/orgs/unknown/projects/9',
        expectedToken: 'default-token',
      },
    ];

    const observed = itemRepositoryTokenCases.map((itemRepositoryTokenCase) => {
      const builtTokens: string[] = [];
      const resolve = createConsoleProjectItemRepositoryResolverByConsoleConfig(
        'default-token',
        consoleProjects,
        consoleGithubTokens,
        null,
        (githubToken: string) => {
          builtTokens.push(githubToken);
          return { readToken: githubToken };
        },
      );
      const repository = resolve(itemRepositoryTokenCase.projectUrl);
      return {
        name: itemRepositoryTokenCase.name,
        builtTokens,
        readToken: repository.readToken,
      };
    });

    expect(observed).toEqual(
      itemRepositoryTokenCases.map((itemRepositoryTokenCase) => ({
        name: itemRepositoryTokenCase.name,
        builtTokens: [itemRepositoryTokenCase.expectedToken],
        readToken: itemRepositoryTokenCase.expectedToken,
      })),
    );
  });
});
