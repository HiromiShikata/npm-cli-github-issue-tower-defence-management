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

import { GitHubRecentCommentListingRepository } from './GitHubRecentCommentListingRepository';
import { ReadTokenSource } from './BaseGitHubRepository';
import { GitHubRateLimitError } from './issue/githubRateLimitRetry';

const OWNER_TOKEN = 'owner-token';
const REPOSITORY = 'example-org/example-repo';
const LISTING_URL =
  'https://api.github.com/repos/example-org/example-repo/issues/comments?sort=updated&direction=desc&per_page=100';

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

const listingResponse = (token: string) =>
  new Response(
    JSON.stringify([
      {
        html_url: `https://github.com/${REPOSITORY}/issues/1#issuecomment-${token}`,
        updated_at: '2026-12-29T01:59:30Z',
      },
    ]),
    { status: 200 },
  );

const rateLimitedResponse = () =>
  new Response('Too Many Requests', { status: 429 });

const mockQuotaFetch = () =>
  jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url !== 'https://api.github.com/rate_limit') {
      throw new Error(`unexpected GET ${url}`);
    }
    const token = new Headers(init?.headers).get('Authorization');
    if (token === null) throw new Error('missing quota token');
    return new Response(
      JSON.stringify({
        resources: {
          core: { remaining: 1000 },
          graphql: { remaining: 0 },
        },
      }),
      { status: 200 },
    );
  });

type ReadTokenCase = {
  name: string;
  tokens: string[];
  responses: Record<string, Response>;
  expectedTokens: string[];
  expectedCommentToken: string;
};

const readTokenCases: ReadTokenCase[] = [
  {
    name: 'uses the first App token',
    tokens: ['app-token-1'],
    responses: { 'app-token-1': listingResponse('app-token-1') },
    expectedTokens: ['Bearer app-token-1'],
    expectedCommentToken: 'app-token-1',
  },
  {
    name: 'moves to the next App token after HTTP 429',
    tokens: ['app-token-1', 'app-token-2'],
    responses: {
      'app-token-1': rateLimitedResponse(),
      'app-token-2': listingResponse('app-token-2'),
    },
    expectedTokens: ['Bearer app-token-1', 'Bearer app-token-2'],
    expectedCommentToken: 'app-token-2',
  },
  {
    name: 'retries with the owner token after an App token is refused',
    tokens: ['app-token-1'],
    responses: {
      'app-token-1': new Response('Forbidden', { status: 403 }),
      [OWNER_TOKEN]: listingResponse(OWNER_TOKEN),
    },
    expectedTokens: ['Bearer app-token-1', 'Bearer owner-token'],
    expectedCommentToken: OWNER_TOKEN,
  },
  {
    name: 'uses the owner token when there are no App tokens',
    tokens: [],
    responses: { [OWNER_TOKEN]: listingResponse(OWNER_TOKEN) },
    expectedTokens: ['Bearer owner-token'],
    expectedCommentToken: OWNER_TOKEN,
  },
];

describe('GitHubRecentCommentListingRepository read token selection', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    mockGet.mockReset();
  });

  test.each(readTokenCases)(
    '$name and returns the parsed comments',
    async ({ tokens, responses, expectedTokens, expectedCommentToken }) => {
      quotaByToken(tokens);
      mockQuotaFetch();
      const observedTokens: string[] = [];
      const fetchFn: typeof fetch = async (_input, init) => {
        const token = new Headers(init?.headers).get('Authorization') ?? '';
        observedTokens.push(token);
        const response = responses[token.replace('Bearer ', '')];
        if (response === undefined)
          throw new Error(`unexpected token ${token}`);
        return response.clone();
      };
      const repository = new GitHubRecentCommentListingRepository(
        OWNER_TOKEN,
        fetchFn,
        sourceOf(tokens),
      );

      const comments = await repository.listRecentComments(REPOSITORY);

      expect(observedTokens).toEqual(expectedTokens);
      expect(comments).toEqual([
        {
          issueUrl: `https://github.com/${REPOSITORY}/issues/1`,
          updatedAt: new Date('2026-12-29T01:59:30Z'),
        },
      ]);
      expect(observedTokens[observedTokens.length - 1]).toBe(
        `Bearer ${expectedCommentToken}`,
      );
    },
  );

  test('throws GitHubRateLimitError without the owner token after every App token is exhausted', async () => {
    const tokens = ['app-token-1', 'app-token-2'];
    quotaByToken(tokens);
    mockQuotaFetch();
    const observedTokens: string[] = [];
    const fetchFn: typeof fetch = async (_input, init) => {
      const token = new Headers(init?.headers).get('Authorization') ?? '';
      observedTokens.push(token);
      return rateLimitedResponse();
    };
    const repository = new GitHubRecentCommentListingRepository(
      OWNER_TOKEN,
      fetchFn,
      sourceOf(tokens),
    );

    await expect(
      repository.listRecentComments(REPOSITORY),
    ).rejects.toBeInstanceOf(GitHubRateLimitError);
    expect(observedTokens).toEqual([
      'Bearer app-token-1',
      'Bearer app-token-2',
    ]);
  });

  test('sends the listing request to the expected URL', async () => {
    quotaByToken([]);
    mockQuotaFetch();
    const sentUrls: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      sentUrls.push(
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      return listingResponse(OWNER_TOKEN);
    };
    const repository = new GitHubRecentCommentListingRepository(
      OWNER_TOKEN,
      fetchFn,
      sourceOf([]),
    );

    await repository.listRecentComments(REPOSITORY);

    expect(sentUrls).toEqual([LISTING_URL]);
  });
});
