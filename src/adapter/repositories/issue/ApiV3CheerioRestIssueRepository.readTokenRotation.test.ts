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

  it('uses the owner token and makes no quota request when no App token is configured', async () => {
    const requestedTokens = stubGitHub({}, []);
    const repository = createRepository(async () => []);

    await repository.getPullRequestChangedFilePaths(prUrl);

    expect(requestedTokens).toEqual(['owner-token']);
    expect(mockKyGet).not.toHaveBeenCalled();
  });
});
