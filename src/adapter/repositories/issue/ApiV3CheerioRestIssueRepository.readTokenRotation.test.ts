const mockKyGet = jest.fn();

jest.mock('ky', () => ({
  default: {
    get: mockKyGet,
    post: jest.fn(),
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
    extend: jest.fn(),
    create: jest.fn(),
    stop: jest.fn(),
  },
  __esModule: true,
}));

const mockCheckSecondaryRateLimitBreaker = jest.fn(
  (): { isBlocked: boolean; resetTimeMs: number | null } => ({
    isBlocked: false,
    resetTimeMs: null,
  }),
);

jest.mock('./githubSecondaryRateLimitBreaker', () => ({
  checkSecondaryRateLimitBreaker: mockCheckSecondaryRateLimitBreaker,
  writeSecondaryRateLimitState: jest.fn(),
  secondaryRateLimitStateFilePath: () => '/tmp/test-breaker-state.json',
}));

import { ApiV3CheerioRestIssueRepository } from './ApiV3CheerioRestIssueRepository';
import { mock } from 'jest-mock-extended';
import { GitHubConfirmedNotFoundError } from '../../../domain/usecases/ClearDependedIssueURLUseCase';
import { GitHubAppReadRefusedError } from './githubRateLimitRetry';
import type { ApiV3IssueRepository } from './ApiV3IssueRepository';
import type { RestIssueRepository } from './RestIssueRepository';
import type { GraphqlProjectItemRepository } from './GraphqlProjectItemRepository';
import type { LocalStorageCacheRepository } from '../LocalStorageCacheRepository';
import type { LocalStorageRepository } from '../LocalStorageRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { DateRepository } from '../../../domain/usecases/adapter-interfaces/DateRepository';

type FakeResponse = {
  ok: boolean;
  status: number;
  headers: Headers;
  json: () => Promise<unknown>;
  clone: () => { text: () => Promise<string> };
};

const bearerTokenOf = (init: RequestInit | undefined): string =>
  (new Headers(init?.headers).get('Authorization') ?? '').replace(
    'Bearer ',
    '',
  );

const jsonResponse = (body: unknown): FakeResponse => ({
  ok: true,
  status: 200,
  headers: new Headers(),
  json: async () => body,
  clone: () => ({ text: async () => JSON.stringify(body) }),
});

const rateLimitedResponse = (): FakeResponse => ({
  ok: false,
  status: 403,
  headers: new Headers({ 'x-ratelimit-remaining': '0' }),
  json: async () => ({ message: 'API rate limit exceeded' }),
  clone: () => ({ text: async () => '{"message":"API rate limit exceeded"}' }),
});

const stubGitHub = (
  coreRemainingByAppToken: Record<string, number>,
  rateLimitedAppTokens: string[],
): string[] => {
  const requestedTokens: string[] = [];
  mockKyGet.mockImplementation(
    (_url: string, options: { headers: { Authorization: string } }) => ({
      json: async () => {
        const token = options.headers.Authorization.replace('Bearer ', '');
        return {
          resources: {
            core: { remaining: coreRemainingByAppToken[token] },
            graphql: { remaining: 0 },
          },
        };
      },
    }),
  );
  const fetchMock = jest.fn(
    async (_url: string, init: { headers: { Authorization: string } }) => {
      const token = init.headers.Authorization.replace('Bearer ', '');
      requestedTokens.push(token);
      return rateLimitedAppTokens.includes(token)
        ? rateLimitedResponse()
        : jsonResponse([{ filename: 'src/index.ts' }]);
    },
  );
  Object.defineProperty(globalThis, 'fetch', {
    value: fetchMock,
    writable: true,
    configurable: true,
  });
  return requestedTokens;
};

const createRepository = (
  readTokenSource: () => Promise<string[]>,
): ApiV3CheerioRestIssueRepository =>
  new ApiV3CheerioRestIssueRepository(
    mock<ApiV3IssueRepository>(),
    mock<RestIssueRepository>(),
    mock<GraphqlProjectItemRepository>(),
    mock<LocalStorageCacheRepository>(),
    mock<ProjectRepository>(),
    mock<DateRepository>(),
    mock<LocalStorageRepository>(),
    'owner-token',
    jest.fn().mockResolvedValue(undefined),
    readTokenSource,
  );

describe('ApiV3CheerioRestIssueRepository read token rotation', () => {
  const prUrl = 'https://github.com/owner/repo/pull/7';

  beforeEach(() => {
    mockKyGet.mockReset();
  });

  it('reads pull request files with the App token that has the most core quota', async () => {
    const requestedTokens = stubGitHub({ 'app-a': 100, 'app-b': 4000 }, []);
    const repository = createRepository(async () => ['app-a', 'app-b']);

    const paths = await repository.getPullRequestChangedFilePaths(prUrl);

    expect(paths).toEqual(['src/index.ts']);
    expect(requestedTokens).toEqual(['app-b']);
  });

  it('falls back to the owner token when every App token is rate-limited', async () => {
    const requestedTokens = stubGitHub({ 'app-a': 100, 'app-b': 4000 }, [
      'app-a',
      'app-b',
    ]);
    const repository = createRepository(async () => ['app-a', 'app-b']);

    const paths = await repository.getPullRequestChangedFilePaths(prUrl);

    expect(paths).toEqual(['src/index.ts']);
    expect(requestedTokens.at(-1)).toBe('owner-token');
    expect([...new Set(requestedTokens)]).toEqual([
      'app-b',
      'app-a',
      'owner-token',
    ]);
  });

  it('surfaces a read that an App token refuses with HTTP 404 without using the owner token', async () => {
    const requestedTokens: string[] = [];
    mockKyGet.mockImplementation(
      (_url: string, options: { headers: { Authorization: string } }) => ({
        json: async () => ({
          resources: {
            core: {
              remaining: options.headers.Authorization.includes('app-b')
                ? 4000
                : 100,
            },
            graphql: { remaining: 0 },
          },
        }),
      }),
    );
    Object.defineProperty(globalThis, 'fetch', {
      value: jest.fn(async (_url: string, init?: RequestInit) => {
        requestedTokens.push(bearerTokenOf(init));
        return new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
      writable: true,
      configurable: true,
    });
    const repository = createRepository(async () => ['app-a', 'app-b']);

    await expect(
      repository.getPullRequestChangedFilePaths(prUrl),
    ).rejects.toBeInstanceOf(GitHubAppReadRefusedError);
    expect(requestedTokens).toEqual(['app-b']);
  });

  it('does not report an App token 404 on an issue state read as a confirmed not-found', async () => {
    const requestedTokens: string[] = [];
    mockKyGet.mockImplementation(
      (_url: string, options: { headers: { Authorization: string } }) => ({
        json: async () => ({
          resources: {
            core: {
              remaining: options.headers.Authorization.includes('app-b')
                ? 4000
                : 100,
            },
            graphql: { remaining: 0 },
          },
        }),
      }),
    );
    Object.defineProperty(globalThis, 'fetch', {
      value: jest.fn(async (_url: string, init?: RequestInit) => {
        requestedTokens.push(bearerTokenOf(init));
        return new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
      writable: true,
      configurable: true,
    });
    const repository = createRepository(async () => ['app-b']);

    const error: unknown = await repository
      .getIssueOrPullRequestState(prUrl)
      .then(
        () => undefined,
        (caught: unknown) => caught,
      );

    expect(error).toBeInstanceOf(GitHubAppReadRefusedError);
    expect(error).not.toBeInstanceOf(GitHubConfirmedNotFoundError);
    expect(requestedTokens).toEqual(['app-b']);
  });

  it('uses the owner token and makes no quota request when no App token is configured', async () => {
    const requestedTokens = stubGitHub({}, []);
    const repository = createRepository(async () => []);

    await repository.getPullRequestChangedFilePaths(prUrl);

    expect(requestedTokens).toEqual(['owner-token']);
    expect(mockKyGet).not.toHaveBeenCalled();
  });
});

describe('ApiV3CheerioRestIssueRepository commit check-run read token rotation', () => {
  const pullRequestUrl = 'https://github.com/owner/repo/pull/7';

  const pullRequestBody = {
    html_url: pullRequestUrl,
    state: 'open',
    draft: false,
    mergeable: true,
    created_at: '2024-01-01T00:00:00Z',
    head: { ref: 'feature/x', sha: 'sha-1' },
    base: { ref: 'main' },
  };

  const stubCommitReads = (
    coreRemainingByAppToken: Record<string, number>,
    refusedCheckRunTokens: string[],
  ): string[] => {
    const checkRunTokens: string[] = [];
    mockKyGet.mockImplementation(
      (_url: string, options: { headers: { Authorization: string } }) => ({
        json: async () => ({
          resources: {
            core: {
              remaining:
                coreRemainingByAppToken[
                  options.headers.Authorization.replace('Bearer ', '')
                ],
            },
            graphql: { remaining: 0 },
          },
        }),
      }),
    );
    Object.defineProperty(globalThis, 'fetch', {
      value: jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const token = bearerTokenOf(init);
        if (url.includes('/pulls/7')) {
          return new Response(JSON.stringify(pullRequestBody), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/check-runs')) {
          checkRunTokens.push(token);
          if (refusedCheckRunTokens.includes(token)) {
            return new Response(
              JSON.stringify({
                message: 'Resource not accessible by integration',
              }),
              { status: 403, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              total_count: 1,
              check_runs: [{ name: 'test', conclusion: 'success', id: 1 }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/rules/branches/') || url.includes('/branches/')) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/status')) {
          return new Response(JSON.stringify({ statuses: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return Promise.reject(new Error(`unexpected request: ${url}`));
      }),
      writable: true,
      configurable: true,
    });
    return checkRunTokens;
  };

  const createRepository = (
    readTokenSource: () => Promise<string[]>,
  ): ApiV3CheerioRestIssueRepository => {
    const dateRepository = mock<DateRepository>();
    dateRepository.now.mockResolvedValue(new Date('2026-01-01T00:00:00.000Z'));
    return new ApiV3CheerioRestIssueRepository(
      mock<ApiV3IssueRepository>(),
      mock<RestIssueRepository>(),
      mock<GraphqlProjectItemRepository>(),
      mock<LocalStorageCacheRepository>(),
      mock<ProjectRepository>(),
      dateRepository,
      mock<LocalStorageRepository>(),
      'owner-token',
      jest.fn().mockResolvedValue(undefined),
      readTokenSource,
    );
  };

  beforeEach(() => {
    mockKyGet.mockReset();
  });

  it('reads check runs with the owner token even when App tokens are configured, because the minted App tokens request no checks permission', async () => {
    const checkRunTokens = stubCommitReads({ 'app-a': 4000 }, []);
    const repository = createRepository(async () => ['app-a']);

    const status = await repository.getOpenPullRequestCiStatus(pullRequestUrl);

    expect(status?.isCiStateSuccess).toBe(true);
    expect(checkRunTokens).toEqual(['owner-token']);
  });

  it('reads check runs with the owner token when no App token is configured', async () => {
    const checkRunTokens = stubCommitReads({}, []);
    const repository = createRepository(async () => []);

    const status = await repository.getOpenPullRequestCiStatus(pullRequestUrl);

    expect(status?.isCiStateSuccess).toBe(true);
    expect(checkRunTokens).toEqual(['owner-token']);
  });
});
