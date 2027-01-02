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

import {
  noReadTokens,
  ReadTokenSource,
  withGithubReadToken,
} from './BaseGitHubRepository';
import { GitHubRateLimitError } from './issue/githubRateLimitRetry';

const OWNER_TOKEN = 'owner-token';

const sourceOf =
  (tokens: string[]): ReadTokenSource =>
  async () =>
    tokens;

const quotaByToken = (tokens: string[]) =>
  mockGet.mockImplementation(
    (url: string, options: { headers: { Authorization: string } }) => {
      if (url !== 'https://api.github.com/rate_limit') {
        throw new Error(`unexpected GET ${url}`);
      }
      const token = options.headers.Authorization.replace('Bearer ', '');
      if (!tokens.includes(token)) {
        throw new Error(`no quota for ${token}`);
      }
      return {
        json: async () => ({
          resources: {
            core: { remaining: 1000 },
            graphql: { remaining: 0 },
          },
        }),
      };
    },
  );

const rateLimitedError = (status: number, headers: HeadersInit = {}) =>
  Object.assign(new Error('rate limited'), {
    response: new Response('rate limited', { status, headers }),
  });

describe('withGithubReadToken', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    mockGet.mockReset();
  });

  it('reads with the owner token when no read token is configured', async () => {
    const call = jest.fn(async (token: string) => `read with ${token}`);

    const result = await withGithubReadToken(
      'core',
      noReadTokens,
      OWNER_TOKEN,
      call,
    );

    expect(result).toBe(`read with ${OWNER_TOKEN}`);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(OWNER_TOKEN);
  });

  it.each([
    {
      name: 'HTTP 429',
      error: rateLimitedError(429),
    },
    {
      name: 'primary rate-limit signal',
      error: rateLimitedError(403, {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': '4102444800',
      }),
    },
  ])(
    'throws GitHubRateLimitError and never calls the owner token after $name exhausts every App token',
    async ({ error }) => {
      quotaByToken(['app-token-1', 'app-token-2']);
      const call = jest.fn(async (): Promise<string> => {
        throw error;
      });

      await expect(
        withGithubReadToken(
          'core',
          sourceOf(['app-token-1', 'app-token-2']),
          OWNER_TOKEN,
          call,
        ),
      ).rejects.toBeInstanceOf(GitHubRateLimitError);

      expect(call.mock.calls).toEqual([['app-token-1'], ['app-token-2']]);
    },
  );

  it('throws GitHubRateLimitError without the owner token when the only App token is exhausted', async () => {
    quotaByToken(['app-token-1']);
    const call = jest.fn(async (token: string): Promise<string> => {
      if (token === 'app-token-1') {
        throw rateLimitedError(429);
      }
      return `read with ${token}`;
    });

    await expect(
      withGithubReadToken('core', sourceOf(['app-token-1']), OWNER_TOKEN, call),
    ).rejects.toBeInstanceOf(GitHubRateLimitError);

    expect(call.mock.calls).toEqual([['app-token-1']]);
  });

  it('carries the reset time of the exhausted App token on GitHubRateLimitError', async () => {
    quotaByToken(['app-token-1']);
    const call = jest.fn(async (): Promise<string> => {
      throw rateLimitedError(403, {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': '4102444800',
      });
    });

    const error: unknown = await withGithubReadToken(
      'core',
      sourceOf(['app-token-1']),
      OWNER_TOKEN,
      call,
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GitHubRateLimitError);
    expect(error).toMatchObject({
      rateLimitResetAt: '2100-01-01T00:00:00.000Z',
    });
  });

  it('keeps the owner-token retry when a GitHub App token refuses the read with HTTP 401', async () => {
    quotaByToken(['app-token-1']);
    const call = jest.fn(async (token: string): Promise<string> => {
      if (token === 'app-token-1') {
        throw Object.assign(new Error('bad credentials'), {
          response: new Response('bad credentials', { status: 401 }),
        });
      }
      return `read with ${token}`;
    });

    const result = await withGithubReadToken(
      'core',
      sourceOf(['app-token-1']),
      OWNER_TOKEN,
      call,
    );

    expect(result).toBe(`read with ${OWNER_TOKEN}`);
    expect(call.mock.calls).toEqual([['app-token-1'], [OWNER_TOKEN]]);
  });

  it('reads with the owner token at the first App token refusal with HTTP 401, without trying the other App tokens', async () => {
    quotaByToken(['app-token-1', 'app-token-2']);
    const call = jest.fn(async (token: string): Promise<string> => {
      if (token.startsWith('app-token-')) {
        throw Object.assign(new Error('bad credentials'), {
          response: new Response('bad credentials', { status: 401 }),
        });
      }
      return `read with ${token}`;
    });

    const result = await withGithubReadToken(
      'core',
      sourceOf(['app-token-1', 'app-token-2']),
      OWNER_TOKEN,
      call,
    );

    expect(result).toBe(`read with ${OWNER_TOKEN}`);
    expect(call.mock.calls).toEqual([['app-token-1'], [OWNER_TOKEN]]);
  });

  it('reads with the owner token when an App token refuses before another App token is rate-limited', async () => {
    quotaByToken(['app-token-1', 'app-token-2']);
    const call = jest.fn(async (token: string): Promise<string> => {
      if (token === 'app-token-1') {
        throw Object.assign(new Error('forbidden'), {
          response: new Response('forbidden', { status: 403 }),
        });
      }
      if (token === 'app-token-2') {
        throw rateLimitedError(429);
      }
      return `read with ${token}`;
    });

    const result = await withGithubReadToken(
      'core',
      sourceOf(['app-token-1', 'app-token-2']),
      OWNER_TOKEN,
      call,
    );

    expect(result).toBe(`read with ${OWNER_TOKEN}`);
    expect(call.mock.calls).toEqual([['app-token-1'], [OWNER_TOKEN]]);
  });

  it('throws GitHubRateLimitError without the owner token when an App token is rate-limited before another App token refuses', async () => {
    quotaByToken(['app-token-1', 'app-token-2']);
    const call = jest.fn(async (token: string): Promise<string> => {
      if (token === 'app-token-1') {
        throw rateLimitedError(429);
      }
      if (token === 'app-token-2') {
        throw Object.assign(new Error('bad credentials'), {
          response: new Response('bad credentials', { status: 401 }),
        });
      }
      return `read with ${token}`;
    });

    await expect(
      withGithubReadToken(
        'core',
        sourceOf(['app-token-1', 'app-token-2']),
        OWNER_TOKEN,
        call,
      ),
    ).rejects.toBeInstanceOf(GitHubRateLimitError);

    expect(call.mock.calls).toEqual([['app-token-1'], ['app-token-2']]);
  });

  it('returns the read from the next App token when the first is exhausted', async () => {
    quotaByToken(['app-token-1', 'app-token-2']);
    const call = jest.fn(async (token: string): Promise<string> => {
      if (token === 'app-token-1') {
        throw rateLimitedError(429);
      }
      return `read with ${token}`;
    });

    const result = await withGithubReadToken(
      'core',
      sourceOf(['app-token-1', 'app-token-2']),
      OWNER_TOKEN,
      call,
    );

    expect(result).toBe('read with app-token-2');
    expect(call.mock.calls).toEqual([['app-token-1'], ['app-token-2']]);
  });

  it('throws GitHubRateLimitError without the owner token when a higher-quota App token refuses before an exhausted App token', async () => {
    mockGet.mockImplementation(
      (url: string, options: { headers: { Authorization: string } }) => {
        if (url !== 'https://api.github.com/rate_limit') {
          throw new Error(`unexpected GET ${url}`);
        }
        const token = options.headers.Authorization.replace('Bearer ', '');
        return {
          json: async () => ({
            resources: {
              core: { remaining: token === 'app-token-b' ? 1000 : 0 },
              graphql: { remaining: 0 },
            },
          }),
        };
      },
    );
    const call = jest.fn(async (token: string): Promise<string> => {
      if (token === 'app-token-b') {
        throw Object.assign(new Error('not found'), {
          response: new Response('not found', { status: 404 }),
        });
      }
      throw rateLimitedError(429);
    });

    await expect(
      withGithubReadToken(
        'core',
        sourceOf(['app-token-b', 'app-token-a']),
        OWNER_TOKEN,
        call,
      ),
    ).rejects.toBeInstanceOf(GitHubRateLimitError);

    expect(call.mock.calls).toEqual([['app-token-b'], ['app-token-a']]);
  });

  it('returns the read from a later App token after a rate-limited token and a refusal', async () => {
    const remainingByToken: Record<string, number> = {
      'app-token-a': 1000,
      'app-token-b': 500,
      'app-token-c': 100,
    };
    mockGet.mockImplementation(
      (url: string, options: { headers: { Authorization: string } }) => {
        if (url !== 'https://api.github.com/rate_limit') {
          throw new Error(`unexpected GET ${url}`);
        }
        const token = options.headers.Authorization.replace('Bearer ', '');
        return {
          json: async () => ({
            resources: {
              core: { remaining: remainingByToken[token] },
              graphql: { remaining: 0 },
            },
          }),
        };
      },
    );
    const call = jest.fn(async (token: string): Promise<string> => {
      if (token === 'app-token-a') {
        throw rateLimitedError(429);
      }
      if (token === 'app-token-b') {
        throw Object.assign(new Error('not found'), {
          response: new Response('not found', { status: 404 }),
        });
      }
      return `read with ${token}`;
    });

    const result = await withGithubReadToken(
      'core',
      sourceOf(['app-token-a', 'app-token-b', 'app-token-c']),
      OWNER_TOKEN,
      call,
    );

    expect(result).toBe('read with app-token-c');
    expect(call.mock.calls).toEqual([
      ['app-token-a'],
      ['app-token-b'],
      ['app-token-c'],
    ]);
  });
});
