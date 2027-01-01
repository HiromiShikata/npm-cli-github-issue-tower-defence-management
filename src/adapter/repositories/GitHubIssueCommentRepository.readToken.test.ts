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

import { GitHubIssueCommentRepository } from './GitHubIssueCommentRepository';
import { Issue } from '../../domain/entities/Issue';
import { noReadTokens, ReadTokenSource } from './BaseGitHubRepository';

const OWNER_TOKEN = 'owner-token';
const ISSUE_URL = 'https://github.com/HiromiShikata/test-repo/issues/123';
const COMMENTS_URL =
  'https://api.github.com/repos/HiromiShikata/test-repo/issues/123/comments?per_page=100&page=1';

const buildIssue = (): Issue => ({
  url: ISSUE_URL,
  nameWithOwner: 'HiromiShikata/test-repo',
  number: 123,
  title: 'Test Issue',
  state: 'OPEN',
  status: null,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  assignees: [],
  labels: [],
  org: 'HiromiShikata',
  repo: 'test-repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2024-01-01T00:00:00Z'),
  author: 'testuser',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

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

const commentPayload = (author: string) => [
  {
    id: 1001,
    user: { login: author },
    body: `Comment from ${author}`,
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
  },
];

const successfulCommentResponse = (author: string) =>
  new Response(JSON.stringify(commentPayload(author)), { status: 200 });

const noSleep = jest.fn<Promise<void>, [number]>().mockResolvedValue(undefined);

describe('GitHubIssueCommentRepository read token selection', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    mockGet.mockReset();
  });

  it('sends the first App token on a comment-page request', async () => {
    quotaByToken(['app-token-1']);
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(successfulCommentResponse('app-token-1'));
    const repository = new GitHubIssueCommentRepository(
      OWNER_TOKEN,
      null,
      noSleep,
      sourceOf(['app-token-1']),
    );

    await repository.getCommentsFromIssue(buildIssue());

    expect(fetchSpy).toHaveBeenCalledWith(COMMENTS_URL, {
      headers: {
        Authorization: 'Bearer app-token-1',
        Accept: 'application/vnd.github+json',
      },
    });
  });

  it.each([
    {
      name: 'HTTP 429',
      response: new Response('Too Many Requests', { status: 429 }),
    },
    {
      name: 'primary rate-limit signal',
      response: new Response('API rate limit exceeded', {
        status: 403,
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '4102444800',
        },
      }),
    },
  ])(
    'uses the next App token and then the owner token after $name exhaustion',
    async ({ response }) => {
      quotaByToken(['app-token-1', 'app-token-2']);
      const observedTokens: string[] = [];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementation(async (_input, init) => {
          const token = new Headers(init?.headers).get('Authorization');
          observedTokens.push(token ?? '');
          if (observedTokens.length < 3) return response.clone();
          return successfulCommentResponse(OWNER_TOKEN);
        });
      const repository = new GitHubIssueCommentRepository(
        OWNER_TOKEN,
        null,
        noSleep,
        sourceOf(['app-token-1', 'app-token-2']),
      );

      const comments = await repository.getCommentsFromIssue(buildIssue());

      expect(observedTokens).toEqual([
        'Bearer app-token-1',
        'Bearer app-token-2',
        'Bearer owner-token',
      ]);
      expect(comments[0]?.content).toBe('Comment from owner-token');
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    },
  );

  it.each([401, 403])(
    'retries a comment read refused with HTTP %i using the owner token',
    async (status) => {
      quotaByToken(['app-token-1']);
      const observedTokens: string[] = [];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementation(async (_input, init) => {
          const token = new Headers(init?.headers).get('Authorization');
          observedTokens.push(token ?? '');
          return observedTokens.length === 1
            ? new Response('Refused', { status })
            : successfulCommentResponse(OWNER_TOKEN);
        });
      const repository = new GitHubIssueCommentRepository(
        OWNER_TOKEN,
        null,
        noSleep,
        sourceOf(['app-token-1']),
      );

      const comments = await repository.getCommentsFromIssue(buildIssue());

      expect(observedTokens).toEqual([
        'Bearer app-token-1',
        'Bearer owner-token',
      ]);
      expect(comments[0]?.author).toBe(OWNER_TOKEN);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    { name: 'an empty read-token source', source: sourceOf([]) },
    { name: 'the default read-token source', source: noReadTokens },
  ])('uses the owner token with $name', async ({ source }) => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(successfulCommentResponse(OWNER_TOKEN));
    const repository = new GitHubIssueCommentRepository(
      OWNER_TOKEN,
      null,
      noSleep,
      source,
    );

    const comments = await repository.getCommentsFromIssue(buildIssue());

    expect(fetchSpy).toHaveBeenCalledWith(
      COMMENTS_URL,
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer owner-token',
        }),
      }),
    );
    expect(comments[0]?.author).toBe(OWNER_TOKEN);
  });

  it('always uses the owner token for createComment and updateComment', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ id: 1001 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const repository = new GitHubIssueCommentRepository(
      OWNER_TOKEN,
      null,
      noSleep,
      sourceOf(['app-token-1']),
    );

    await repository.createComment(buildIssue(), 'created comment');
    await repository.updateComment(buildIssue(), '1001', 'updated comment');

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    for (const call of fetchSpy.mock.calls) {
      expect(new Headers(call[1]?.headers).get('Authorization')).toBe(
        'Bearer owner-token',
      );
      expect(new Headers(call[1]?.headers).get('Authorization')).not.toBe(
        'Bearer app-token-1',
      );
    }
  });
});
