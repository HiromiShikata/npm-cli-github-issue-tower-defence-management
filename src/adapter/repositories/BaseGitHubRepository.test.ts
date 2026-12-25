const mockGet = jest.fn();

jest.mock('ky', () => ({
  default: {
    get: mockGet,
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

import { BaseGitHubRepository, ReadTokenSource } from './BaseGitHubRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import { GitHubRateLimitError } from './issue/githubRateLimitRetry';

const localStorageRepository = new LocalStorageRepository();

type Quota = { core: number; graphql: number };

const quotaByToken = (quotas: Record<string, Quota | 'unknown' | undefined>) =>
  mockGet.mockImplementation(
    (url: string, options: { headers: { Authorization: string } }) => ({
      json: async () => {
        if (url !== 'https://api.github.com/rate_limit') {
          throw new Error(`unexpected GET ${url}`);
        }
        const token = options.headers.Authorization.replace('Bearer ', '');
        const quota = quotas[token];
        if (quota === undefined || quota === 'unknown') {
          throw new Error(`no quota for ${token}`);
        }
        return {
          resources: {
            core: { remaining: quota.core },
            graphql: { remaining: quota.graphql },
          },
        };
      },
    }),
  );

const rateLimitedResponse = (
  status: number,
  headerEntries: [string, string][],
  bodyText: string,
) => ({
  status,
  statusText: '',
  headers: new Headers(headerEntries),
  clone: () => ({ text: async () => bodyText }),
});

class TestGitHubRepository extends BaseGitHubRepository {
  constructor(ghToken: string, readTokenSource?: ReadTokenSource) {
    super(localStorageRepository, ghToken, readTokenSource);
  }
  extractIssueFromUrlPublic = this.extractIssueFromUrl;
  callWithReadToken<T>(
    bucket: 'core' | 'graphql',
    call: (token: string) => Promise<T>,
  ): Promise<T> {
    return this.withReadToken(bucket, call);
  }
}

const sourceOf =
  (tokens: string[]): ReadTokenSource =>
  async () =>
    tokens;

describe('BaseGitHubRepository', () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  describe('extractIssueFromUrl', () => {
    it('should return issue number', () => {
      const repo = new TestGitHubRepository('owner-token');
      const extracted = repo.extractIssueFromUrlPublic(
        'https://github.com/HiromiShikata/test-repository/issues/38',
      );
      expect(extracted).toEqual({
        owner: 'HiromiShikata',
        repo: 'test-repository',
        issueNumber: 38,
        isIssue: true,
      });
    });
  });

  describe('withReadToken', () => {
    it('uses the owner token and makes no quota request when the source is empty', async () => {
      const repo = new TestGitHubRepository('owner-token', sourceOf([]));
      const attempted: string[] = [];

      const result = await repo.callWithReadToken('core', async (token) => {
        attempted.push(token);
        return 'ok';
      });

      expect(result).toBe('ok');
      expect(attempted).toEqual(['owner-token']);
      expect(mockGet).not.toHaveBeenCalled();
    });

    it.each([
      {
        name: 'core bucket tries the App token with the most core quota first',
        quotas: {
          'app-a': { core: 100, graphql: 0 },
          'app-b': { core: 5000, graphql: 0 },
          'app-c': { core: 300, graphql: 0 },
        },
        bucket: 'core' as const,
        expectedAttempts: ['app-b', 'app-c', 'app-a', 'owner-token'],
      },
      {
        name: 'graphql bucket orders by remaining graphql quota',
        quotas: {
          'app-a': { core: 9000, graphql: 10 },
          'app-b': { core: 1, graphql: 4000 },
        },
        bucket: 'graphql' as const,
        expectedAttempts: ['app-b', 'app-a', 'owner-token'],
      },
      {
        name: 'a token with unknown quota is tried last',
        quotas: {
          'app-a': 'unknown' as const,
          'app-b': { core: 10, graphql: 10 },
        },
        bucket: 'core' as const,
        expectedAttempts: ['app-b', 'app-a', 'owner-token'],
      },
    ])('$name', async ({ quotas, bucket, expectedAttempts }) => {
      quotaByToken(quotas);
      const repo = new TestGitHubRepository(
        'owner-token',
        sourceOf(Object.keys(quotas)),
      );
      const attempted: string[] = [];

      await repo
        .callWithReadToken(bucket, async (token) => {
          attempted.push(token);
          throw new GitHubRateLimitError('rate limited');
        })
        .catch(() => undefined);

      expect(attempted).toEqual(expectedAttempts);
    });

    it('moves to the next App token on a rate-limit error and returns its result', async () => {
      quotaByToken({
        'app-a': { core: 5000, graphql: 0 },
        'app-b': { core: 100, graphql: 0 },
      });
      const repo = new TestGitHubRepository(
        'owner-token',
        sourceOf(['app-a', 'app-b']),
      );
      const attempted: string[] = [];

      const result = await repo.callWithReadToken('core', async (token) => {
        attempted.push(token);
        if (token === 'app-a') {
          throw new GitHubRateLimitError('rate limited');
        }
        return 'from-app-b';
      });

      expect(result).toBe('from-app-b');
      expect(attempted).toEqual(['app-a', 'app-b']);
    });

    it.each([
      {
        name: 'HTTP 403 with exhausted x-ratelimit-remaining',
        error: rateLimitedResponse(
          403,
          [['x-ratelimit-remaining', '0']],
          '{"message":"API rate limit exceeded"}',
        ),
      },
      {
        name: 'HTTP 429',
        error: rateLimitedResponse(429, [], '{"message":"Too Many Requests"}'),
      },
    ])('moves to the next token on $name', async ({ error }) => {
      quotaByToken({
        'app-a': { core: 5000, graphql: 0 },
        'app-b': { core: 100, graphql: 0 },
      });
      const repo = new TestGitHubRepository(
        'owner-token',
        sourceOf(['app-a', 'app-b']),
      );
      const attempted: string[] = [];

      const result = await repo.callWithReadToken('core', async (token) => {
        attempted.push(token);
        if (token === 'app-a') {
          throw Object.assign(new Error('Request failed'), { response: error });
        }
        return 'from-app-b';
      });

      expect(result).toBe('from-app-b');
      expect(attempted).toEqual(['app-a', 'app-b']);
    });

    it('falls back to the owner token after every App token is rate-limited', async () => {
      quotaByToken({
        'app-a': { core: 5000, graphql: 0 },
        'app-b': { core: 100, graphql: 0 },
      });
      const repo = new TestGitHubRepository(
        'owner-token',
        sourceOf(['app-a', 'app-b']),
      );
      const attempted: string[] = [];

      const result = await repo.callWithReadToken('core', async (token) => {
        attempted.push(token);
        if (token !== 'owner-token') {
          throw new GitHubRateLimitError('rate limited');
        }
        return 'from-owner';
      });

      expect(result).toBe('from-owner');
      expect(attempted).toEqual(['app-a', 'app-b', 'owner-token']);
    });

    it('rethrows a server error without trying another token', async () => {
      const error = rateLimitedResponse(500, [], 'Internal Server Error');
      quotaByToken({
        'app-a': { core: 5000, graphql: 0 },
        'app-b': { core: 100, graphql: 0 },
      });
      const repo = new TestGitHubRepository(
        'owner-token',
        sourceOf(['app-a', 'app-b']),
      );
      const attempted: string[] = [];
      const failure = Object.assign(new Error('Request failed'), {
        response: error,
      });

      await expect(
        repo.callWithReadToken('core', async (token) => {
          attempted.push(token);
          throw failure;
        }),
      ).rejects.toBe(failure);
      expect(attempted).toEqual(['app-a']);
    });

    it.each([
      {
        name: 'HTTP 401 from an App token',
        error: rateLimitedResponse(401, [], '{"message":"Bad credentials"}'),
      },
      {
        name: 'HTTP 403 that is not a rate limit',
        error: rateLimitedResponse(
          403,
          [],
          '{"message":"Resource not accessible by integration"}',
        ),
      },
      {
        name: 'HTTP 404 from an App token',
        error: rateLimitedResponse(404, [], '{"message":"Not Found"}'),
      },
    ])(
      'retries $name with the owner token and returns its result',
      async ({ error }) => {
        quotaByToken({
          'app-a': { core: 5000, graphql: 0 },
          'app-b': { core: 100, graphql: 0 },
        });
        const repo = new TestGitHubRepository(
          'owner-token',
          sourceOf(['app-a', 'app-b']),
        );
        const attempted: string[] = [];
        const appFailure = Object.assign(new Error('App request failed'), {
          response: error,
        });

        const result = await repo.callWithReadToken('core', async (token) => {
          attempted.push(token);
          if (token === 'app-a') {
            throw appFailure;
          }
          return 'from-owner';
        });

        expect(result).toBe('from-owner');
        expect(attempted).toEqual(['app-a', 'owner-token']);
      },
    );

    it('propagates the owner token failure after an App refusal', async () => {
      quotaByToken({ 'app-a': { core: 5000, graphql: 0 } });
      const repo = new TestGitHubRepository('owner-token', sourceOf(['app-a']));
      const attempted: string[] = [];
      const appFailure = Object.assign(new Error('App request failed'), {
        response: rateLimitedResponse(403, [], 'Forbidden'),
      });
      const ownerFailure = new Error('Owner request failed');

      await expect(
        repo.callWithReadToken('core', async (token) => {
          attempted.push(token);
          if (token === 'app-a') {
            throw appFailure;
          }
          throw ownerFailure;
        }),
      ).rejects.toBe(ownerFailure);
      expect(attempted).toEqual(['app-a', 'owner-token']);
    });
  });
});
