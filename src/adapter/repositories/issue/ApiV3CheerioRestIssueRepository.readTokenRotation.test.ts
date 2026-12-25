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

  it.each([401, 403, 404] as const)(
    'retries an App token refusal with HTTP %s with the owner token',
    async (refusalStatus) => {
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
          if (bearerTokenOf(init) === 'owner-token') {
            return new Response(
              JSON.stringify([{ filename: 'src/index.ts' }]),
              {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              },
            );
          }
          return new Response(JSON.stringify({ message: 'Refused' }), {
            status: refusalStatus,
            headers: { 'Content-Type': 'application/json' },
          });
        }),
        writable: true,
        configurable: true,
      });
      const repository = createRepository(async () => ['app-a', 'app-b']);

      const paths = await repository.getPullRequestChangedFilePaths(prUrl);

      expect(paths).toEqual(['src/index.ts']);
      expect(requestedTokens).toEqual(['app-b', 'owner-token']);
    },
  );

  it('retries an App token 404 on an issue state read with the owner token', async () => {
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
        if (bearerTokenOf(init) === 'owner-token') {
          return new Response(
            JSON.stringify({
              html_url: prUrl,
              state: 'open',
              merged: false,
              draft: false,
              title: 'Owner result',
              body: 'summary',
              additions: 1,
              deletions: 2,
              changed_files: 3,
              head: { ref: 'feature', sha: 'head-sha' },
              base: { ref: 'main' },
              user: { login: 'author' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
      writable: true,
      configurable: true,
    });
    const repository = createRepository(async () => ['app-b']);

    const state = await repository.getIssueOrPullRequestState(prUrl);

    expect(state.title).toBe('Owner result');
    expect(state.state).toBe('open');
    expect(requestedTokens).toEqual(['app-b', 'owner-token']);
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

  it('reads check runs with the App token that has the most core quota', async () => {
    const checkRunTokens = stubCommitReads({ 'app-a': 100, 'app-b': 4000 }, []);
    const repository = createRepository(async () => ['app-a', 'app-b']);

    const status = await repository.getOpenPullRequestCiStatus(pullRequestUrl);

    expect(status?.isCiStateSuccess).toBe(true);
    expect(checkRunTokens).toEqual(['app-b']);
  });

  it('reads check runs with the owner token when no App token is configured', async () => {
    const checkRunTokens = stubCommitReads({}, []);
    const repository = createRepository(async () => []);

    const status = await repository.getOpenPullRequestCiStatus(pullRequestUrl);

    expect(status?.isCiStateSuccess).toBe(true);
    expect(checkRunTokens).toEqual(['owner-token']);
  });
});

type CiReadKind =
  | 'pull-request'
  | 'branch-rules'
  | 'commit-check-runs'
  | 'check-suites'
  | 'suite-check-runs'
  | 'status';

type CiReadRequest = { kind: CiReadKind; token: string };

type CiResponder = (kind: CiReadKind, token: string) => Response;

const ciPullRequestBody = {
  html_url: 'https://github.com/owner/repo/pull/7',
  state: 'open',
  draft: false,
  mergeable: true,
  created_at: '2024-01-01T00:00:00Z',
  head: { ref: 'feature/x', sha: 'sha-1' },
  base: { ref: 'main' },
};

const ciCheckRunsBody = {
  total_count: 1,
  check_runs: [{ name: 'test', conclusion: 'success', id: 1 }],
};

const ciSuccessBodies: Record<CiReadKind, unknown> = {
  'pull-request': ciPullRequestBody,
  'branch-rules': [],
  'commit-check-runs': ciCheckRunsBody,
  'check-suites': { total_count: 1, check_suites: [{ id: 11 }] },
  'suite-check-runs': ciCheckRunsBody,
  status: { statuses: [] },
};

const ciReadKindOf = (url: string): CiReadKind | null => {
  if (url.includes('/pulls/7')) {
    return 'pull-request';
  }
  if (url.includes('/branches/')) {
    return 'branch-rules';
  }
  if (url.includes('/commits/sha-1/check-suites')) {
    return 'check-suites';
  }
  if (url.includes('/check-suites/11/check-runs')) {
    return 'suite-check-runs';
  }
  if (url.includes('/commits/sha-1/check-runs')) {
    return 'commit-check-runs';
  }
  if (url.includes('/commits/sha-1/status')) {
    return 'status';
  }
  return null;
};

const ciJsonResponse = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const ciSuccessResponse = (kind: CiReadKind): Response =>
  ciJsonResponse(ciSuccessBodies[kind], 200);

const ciRateLimitedResponse = (): Response =>
  new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
    status: 403,
    headers: {
      'Content-Type': 'application/json',
      'x-ratelimit-remaining': '0',
    },
  });

const ciRefusedResponse = (status: 401 | 403 | 404): Response =>
  ciJsonResponse({ message: 'Resource not accessible by integration' }, status);

const ciNotFoundResponse = (): Response =>
  ciJsonResponse({ message: 'Not Found' }, 404);

const ciResponder = (
  reachesSuiteFallback: boolean,
  appFailure: { kind: CiReadKind; response: () => Response } | null,
): CiResponder => {
  return (kind, token) => {
    if (reachesSuiteFallback && kind === 'commit-check-runs') {
      return token === 'owner-token'
        ? ciNotFoundResponse()
        : ciRateLimitedResponse();
    }
    if (
      appFailure !== null &&
      kind === appFailure.kind &&
      token !== 'owner-token'
    ) {
      return appFailure.response();
    }
    return ciSuccessResponse(kind);
  };
};

const stubCiReads = (
  coreRemainingByAppToken: Record<string, number>,
  respond: CiResponder,
): CiReadRequest[] => {
  const requests: CiReadRequest[] = [];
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
      const kind = ciReadKindOf(url);
      if (kind === null) {
        throw new Error(`unexpected request: ${url}`);
      }
      const token = bearerTokenOf(init);
      requests.push({ kind, token });
      return respond(kind, token);
    }),
    writable: true,
    configurable: true,
  });
  return requests;
};

const tokensOf = (requests: CiReadRequest[], kind: CiReadKind): string[] =>
  requests
    .filter((request) => request.kind === kind)
    .map((request) => request.token);

const createCiReadRepository = (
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

const ciPullRequestUrl = 'https://github.com/owner/repo/pull/7';

const quotaOrderCases: {
  coreRemainingByAppToken: Record<string, number>;
  expectedToken: string;
}[] = [
  {
    coreRemainingByAppToken: { 'app-a': 100, 'app-b': 4000 },
    expectedToken: 'app-b',
  },
  {
    coreRemainingByAppToken: { 'app-a': 4000, 'app-b': 100 },
    expectedToken: 'app-a',
  },
];

const suiteFallbackReadRows: {
  readKind: CiReadKind;
  reachesSuiteFallback: boolean;
}[] = [
  { readKind: 'status', reachesSuiteFallback: false },
  { readKind: 'check-suites', reachesSuiteFallback: true },
  { readKind: 'suite-check-runs', reachesSuiteFallback: true },
];

describe('ApiV3CheerioRestIssueRepository commit status and check-suite read token rotation', () => {
  beforeEach(() => {
    mockKyGet.mockReset();
  });

  it('sends the commit combined status read first with the App token that has the most core quota and never with the owner token while an App token succeeds', async () => {
    for (const { coreRemainingByAppToken, expectedToken } of quotaOrderCases) {
      const requests = stubCiReads(
        coreRemainingByAppToken,
        ciResponder(false, null),
      );
      const repository = createCiReadRepository(async () => ['app-a', 'app-b']);

      const status =
        await repository.getOpenPullRequestCiStatus(ciPullRequestUrl);

      expect(status?.isCiStateSuccess).toBe(true);
      expect(tokensOf(requests, 'status')).toEqual([expectedToken]);
    }
  });

  it('reads the check suite list and each check-suite check-run page with the App token that has the most core quota', async () => {
    for (const { coreRemainingByAppToken, expectedToken } of quotaOrderCases) {
      const requests = stubCiReads(
        coreRemainingByAppToken,
        ciResponder(true, null),
      );
      const repository = createCiReadRepository(async () => ['app-a', 'app-b']);

      const status =
        await repository.getOpenPullRequestCiStatus(ciPullRequestUrl);

      expect(status?.isCiStateSuccess).toBe(true);
      expect(tokensOf(requests, 'check-suites')).toEqual([expectedToken]);
      expect(tokensOf(requests, 'suite-check-runs')).toEqual([expectedToken]);
    }
  });

  it('falls back to the owner token for a read once every App token is rate-limited on it', async () => {
    for (const { readKind, reachesSuiteFallback } of suiteFallbackReadRows) {
      const requests = stubCiReads(
        { 'app-a': 100, 'app-b': 4000 },
        ciResponder(reachesSuiteFallback, {
          kind: readKind,
          response: ciRateLimitedResponse,
        }),
      );
      const repository = createCiReadRepository(async () => ['app-a', 'app-b']);

      const status =
        await repository.getOpenPullRequestCiStatus(ciPullRequestUrl);

      expect(status?.isCiStateSuccess).toBe(true);
      const tokens = tokensOf(requests, readKind);
      expect(tokens.at(-1)).toBe('owner-token');
      expect([...new Set(tokens)]).toEqual(['app-b', 'app-a', 'owner-token']);
    }
  });

  it('retries an App token refusal with the owner token and returns its result', async () => {
    const refusalRows: {
      readKind: CiReadKind;
      reachesSuiteFallback: boolean;
      refusalStatus: 401 | 403 | 404;
    }[] = [
      { readKind: 'status', reachesSuiteFallback: false, refusalStatus: 401 },
      { readKind: 'status', reachesSuiteFallback: false, refusalStatus: 403 },
      { readKind: 'status', reachesSuiteFallback: false, refusalStatus: 404 },
      {
        readKind: 'check-suites',
        reachesSuiteFallback: true,
        refusalStatus: 403,
      },
      {
        readKind: 'check-suites',
        reachesSuiteFallback: true,
        refusalStatus: 404,
      },
      {
        readKind: 'suite-check-runs',
        reachesSuiteFallback: true,
        refusalStatus: 403,
      },
      {
        readKind: 'suite-check-runs',
        reachesSuiteFallback: true,
        refusalStatus: 404,
      },
    ];
    for (const {
      readKind,
      reachesSuiteFallback,
      refusalStatus,
    } of refusalRows) {
      const requests = stubCiReads(
        { 'app-a': 100, 'app-b': 4000 },
        ciResponder(reachesSuiteFallback, {
          kind: readKind,
          response: () => ciRefusedResponse(refusalStatus),
        }),
      );
      const repository = createCiReadRepository(async () => ['app-a', 'app-b']);

      const status =
        await repository.getOpenPullRequestCiStatus(ciPullRequestUrl);

      expect(status?.isCiStateSuccess).toBe(true);
      expect(tokensOf(requests, readKind)).toEqual(['app-b', 'owner-token']);
    }
  });

  it('reads the commit status, check suites and check-suite check-runs with the owner token and makes no quota request when no App token is configured', async () => {
    for (const { readKind, reachesSuiteFallback } of suiteFallbackReadRows) {
      const requests = stubCiReads({}, ciResponder(reachesSuiteFallback, null));
      const repository = createCiReadRepository(async () => []);

      const status =
        await repository.getOpenPullRequestCiStatus(ciPullRequestUrl);

      expect(status?.isCiStateSuccess).toBe(true);
      expect(tokensOf(requests, readKind)).toEqual(['owner-token']);
      expect(requests.every((request) => request.token === 'owner-token')).toBe(
        true,
      );
      expect(mockKyGet).not.toHaveBeenCalled();
    }
  });
});

type BranchReadKind = 'rules' | 'detail';

type BranchReadRequest = { kind: BranchReadKind; token: string };

type BranchResponder = (kind: BranchReadKind, token: string) => Response;

const branchReadKinds: BranchReadKind[] = ['rules', 'detail'];

const branchReadKindOf = (url: string): BranchReadKind | null => {
  if (url.includes('/rules/branches/main')) {
    return 'rules';
  }
  if (url.includes('/branches/main')) {
    return 'detail';
  }
  return null;
};

const branchReadSuccessResponse = (kind: BranchReadKind): Response =>
  ciJsonResponse(kind === 'rules' ? [] : { name: 'main' }, 200);

const branchRefusalStatuses: (401 | 403 | 404)[] = [401, 403, 404];

const branchRateLimitRows: { respond: () => Response }[] = [
  {
    respond: ciRateLimitedResponse,
  },
  {
    respond: () => ciJsonResponse({ message: 'API rate limit exceeded' }, 429),
  },
];

const rateLimitFallbackOrders: {
  coreRemainingByAppToken: Record<string, number>;
  expectedAppTokens: string[];
}[] = [
  {
    coreRemainingByAppToken: { 'app-a': 100, 'app-b': 4000 },
    expectedAppTokens: ['app-b', 'app-a'],
  },
  {
    coreRemainingByAppToken: { 'app-a': 4000, 'app-b': 100 },
    expectedAppTokens: ['app-a', 'app-b'],
  },
];

const stubBranchReads = (
  coreRemainingByAppToken: Record<string, number>,
  respond: BranchResponder,
): BranchReadRequest[] => {
  const requests: BranchReadRequest[] = [];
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
      const branchKind = branchReadKindOf(url);
      if (branchKind !== null) {
        requests.push({ kind: branchKind, token });
        return respond(branchKind, token);
      }
      const ciKind = ciReadKindOf(url);
      if (ciKind === null) {
        throw new Error(`unexpected request: ${url}`);
      }
      return ciSuccessResponse(ciKind);
    }),
    writable: true,
    configurable: true,
  });
  return requests;
};

const branchTokensOf = (
  requests: BranchReadRequest[],
  kind: BranchReadKind,
): string[] =>
  requests
    .filter((request) => request.kind === kind)
    .map((request) => request.token);

describe('ApiV3CheerioRestIssueRepository branch read token rotation', () => {
  beforeEach(() => {
    mockKyGet.mockReset();
  });

  it('sends both branch reads first with the App token that has the most core quota and never with the owner token while an App token succeeds', async () => {
    for (const { coreRemainingByAppToken, expectedToken } of quotaOrderCases) {
      const requests = stubBranchReads(
        coreRemainingByAppToken,
        branchReadSuccessResponse,
      );
      const repository = createCiReadRepository(async () => ['app-a', 'app-b']);

      const status =
        await repository.getOpenPullRequestCiStatus(ciPullRequestUrl);

      expect(status?.isCiStateSuccess).toBe(true);
      for (const kind of branchReadKinds) {
        expect(branchTokensOf(requests, kind)).toEqual([expectedToken]);
      }
      expect(requests.some((request) => request.token === 'owner-token')).toBe(
        false,
      );
    }
  });

  it('falls back to the owner token for a branch read once every App token is rate-limited on it', async () => {
    for (const readKind of branchReadKinds) {
      for (const { respond } of branchRateLimitRows) {
        for (const {
          coreRemainingByAppToken,
          expectedAppTokens,
        } of rateLimitFallbackOrders) {
          const requests = stubBranchReads(
            coreRemainingByAppToken,
            (kind, token) =>
              kind === readKind && token !== 'owner-token'
                ? respond()
                : branchReadSuccessResponse(kind),
          );
          const repository = createCiReadRepository(async () => [
            'app-a',
            'app-b',
          ]);

          const status =
            await repository.getOpenPullRequestCiStatus(ciPullRequestUrl);

          expect(status?.isCiStateSuccess).toBe(true);
          const tokens = branchTokensOf(requests, readKind);
          expect(tokens.at(-1)).toBe('owner-token');
          expect([...new Set(tokens)]).toEqual([
            ...expectedAppTokens,
            'owner-token',
          ]);
        }
      }
    }
  });

  it('retries an App token refusal with the owner token and returns its result', async () => {
    for (const readKind of branchReadKinds) {
      for (const refusalStatus of branchRefusalStatuses) {
        for (const {
          coreRemainingByAppToken,
          expectedToken,
        } of quotaOrderCases) {
          const requests = stubBranchReads(
            coreRemainingByAppToken,
            (kind, token) =>
              kind === readKind && token !== 'owner-token'
                ? ciRefusedResponse(refusalStatus)
                : branchReadSuccessResponse(kind),
          );
          const repository = createCiReadRepository(async () => [
            'app-a',
            'app-b',
          ]);

          const status =
            await repository.getOpenPullRequestCiStatus(ciPullRequestUrl);

          expect(status?.isCiStateSuccess).toBe(true);
          expect(branchTokensOf(requests, readKind)).toEqual([
            expectedToken,
            'owner-token',
          ]);
        }
      }
    }
  });

  it('reads both branch reads with the owner token and makes no quota request when no App token is configured', async () => {
    const requests = stubBranchReads({}, branchReadSuccessResponse);
    const repository = createCiReadRepository(async () => []);

    const status =
      await repository.getOpenPullRequestCiStatus(ciPullRequestUrl);

    expect(status?.isCiStateSuccess).toBe(true);
    for (const kind of branchReadKinds) {
      expect(branchTokensOf(requests, kind)).toEqual(['owner-token']);
    }
    expect(mockKyGet).not.toHaveBeenCalled();
  });
});
