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

import { ApiV3IssueRepository } from './ApiV3IssueRepository';
import { LocalStorageRepository } from '../LocalStorageRepository';
import { GitHubRateLimitError } from './githubRateLimitRetry';

const rateLimitedError = () =>
  Object.assign(new Error('Request failed with status code 403'), {
    response: {
      status: 403,
      headers: new Headers({ 'x-ratelimit-remaining': '0' }),
      clone: () => ({
        text: async () => '{"message":"API rate limit exceeded"}',
      }),
    },
  });

const stubGitHub = (
  coreRemainingByAppToken: Record<string, number>,
  rateLimitedAppTokens: string[],
): string[] => {
  const requestedTokens: string[] = [];
  mockKyGet.mockImplementation(
    (url: string, options: { headers: { Authorization: string } }) => ({
      json: async () => {
        if (url === 'https://api.github.com/rate_limit') {
          const token = options.headers.Authorization.replace('Bearer ', '');
          return {
            resources: {
              core: { remaining: coreRemainingByAppToken[token] },
              graphql: { remaining: 0 },
            },
          };
        }
        const token = options.headers.Authorization.replace('token ', '');
        requestedTokens.push(token);
        if (rateLimitedAppTokens.includes(token)) {
          throw rateLimitedError();
        }
        return { items: [] };
      },
    }),
  );
  return requestedTokens;
};

describe('ApiV3IssueRepository read token rotation', () => {
  beforeEach(() => {
    mockKyGet.mockReset();
  });

  it('searches with the App token that has the most core quota', async () => {
    const requestedTokens = stubGitHub({ 'app-a': 100, 'app-b': 4000 }, []);
    const repository = new ApiV3IssueRepository(
      new LocalStorageRepository(),
      'owner-token',
      async () => ['app-a', 'app-b'],
    );

    await repository.searchIssue({ owner: 'owner', repositoryName: 'repo' });

    expect(requestedTokens).toEqual(['app-b']);
  });

  it('throws GitHubRateLimitError without the owner token when every App token is rate-limited', async () => {
    const requestedTokens = stubGitHub({ 'app-a': 100, 'app-b': 4000 }, [
      'app-a',
      'app-b',
    ]);
    const repository = new ApiV3IssueRepository(
      new LocalStorageRepository(),
      'owner-token',
      async () => ['app-a', 'app-b'],
    );

    await expect(
      repository.searchIssue({ owner: 'owner', repositoryName: 'repo' }),
    ).rejects.toThrow(GitHubRateLimitError);
    expect(requestedTokens).toEqual(['app-b', 'app-a']);
  });

  it('uses only the owner token and no quota request when no App token is configured', async () => {
    const requestedTokens = stubGitHub({}, []);
    const repository = new ApiV3IssueRepository(
      new LocalStorageRepository(),
      'owner-token',
      async () => [],
    );

    await repository.searchIssue({ owner: 'owner', repositoryName: 'repo' });

    expect(requestedTokens).toEqual(['owner-token']);
  });
});
