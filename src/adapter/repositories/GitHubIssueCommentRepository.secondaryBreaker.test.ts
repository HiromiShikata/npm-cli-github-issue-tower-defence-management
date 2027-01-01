import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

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
import { GitHubRateLimitError } from './issue/githubRateLimitRetry';
import { secondaryRateLimitStateFilePath } from './issue/githubSecondaryRateLimitBreaker';

const OWNER_TOKEN = 'owner-token';
const ISSUE_URL = 'https://github.com/HiromiShikata/test-repo/issues/123';
const COMMENTS_URL =
  'https://api.github.com/repos/HiromiShikata/test-repo/issues/123/comments?per_page=100&page=1';
const SECONDARY_RATE_LIMIT_STATE_ENV_VAR =
  'TDPM_GH_SECONDARY_RATE_LIMIT_STATE_FILE';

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

const sourceOf = (tokens: string[]): ReadTokenSource => async () => tokens;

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

const successfulCommentResponse = (author: string) =>
  new Response(
    JSON.stringify([
      {
        id: 1001,
        user: { login: author },
        body: `Comment from ${author}`,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
      },
    ]),
    { status: 200 },
  );

const secondaryRateLimitResponse = () =>
  new Response(
    'You have exceeded a secondary rate limit and have been temporarily blocked from content creation.',
    { status: 403, headers: { 'retry-after': '60' } },
  );

const primaryRateLimitResponse = () =>
  new Response('API rate limit exceeded', {
    status: 403,
    headers: {
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': '4102444800',
    },
  });

const noSleep = jest.fn<Promise<void>, [number]>().mockResolvedValue(undefined);

describe('GitHubIssueCommentRepository App-token secondary breaker behavior', () => {
  let temporaryDirectory: string;
  const originalStateFile = process.env[SECONDARY_RATE_LIMIT_STATE_ENV_VAR];

  beforeAll(() => {
    temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'tdpm-comment-breaker-test-'),
    );
    process.env[SECONDARY_RATE_LIMIT_STATE_ENV_VAR] = path.join(
      temporaryDirectory,
      'gh-secondary-rate-limit.json',
    );
  });

  afterAll(() => {
    if (originalStateFile === undefined) {
      delete process.env[SECONDARY_RATE_LIMIT_STATE_ENV_VAR];
    } else {
      process.env[SECONDARY_RATE_LIMIT_STATE_ENV_VAR] = originalStateFile;
    }
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  beforeEach(() => {
    jest.restoreAllMocks();
    mockGet.mockReset();
    const stateFilePath = secondaryRateLimitStateFilePath();
    if (fs.existsSync(stateFilePath)) fs.unlinkSync(stateFilePath);
  });

  it.each([
    {
      name: 'a secondary rate limit response',
      response: secondaryRateLimitResponse,
      requiresSecondRead: true,
    },
    {
      name: 'a primary rate limit response',
      response: primaryRateLimitResponse,
      requiresSecondRead: false,
    },
  ])(
    'uses the next App token after $name without writing the shared secondary state',
    async ({ response, requiresSecondRead }) => {
      quotaByToken(['app-token-1', 'app-token-2']);
      const observedTokens: string[] = [];
      const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(
        async (_input, init) => {
          const token = new Headers(init?.headers).get('Authorization');
          observedTokens.push(token ?? '');
          if (token === 'Bearer app-token-1') return response();
          if (token === 'Bearer app-token-2') {
            return successfulCommentResponse('app-token-2');
          }
          throw new Error(`unexpected token ${token}`);
        },
      );
      const repository = new GitHubIssueCommentRepository(
        OWNER_TOKEN,
        null,
        noSleep,
        sourceOf(['app-token-1', 'app-token-2']),
      );

      const comments = await repository.getCommentsFromIssue(buildIssue());

      expect(fetchSpy.mock.calls[0]?.[0]).toBe(COMMENTS_URL);
      expect(comments[0]?.content).toBe('Comment from app-token-2');
      expect(observedTokens).toEqual([
        'Bearer app-token-1',
        'Bearer app-token-2',
      ]);
      expect(fs.existsSync(secondaryRateLimitStateFilePath())).toBe(false);

      if (requiresSecondRead) {
        const secondComments = await repository.getCommentsFromIssue(
          buildIssue(),
        );

        expect(secondComments[0]?.content).toBe('Comment from app-token-2');
        expect(observedTokens).toEqual([
          'Bearer app-token-1',
          'Bearer app-token-2',
          'Bearer app-token-1',
          'Bearer app-token-2',
        ]);
        expect(fetchSpy).toHaveBeenCalledTimes(4);
        expect(fs.existsSync(secondaryRateLimitStateFilePath())).toBe(false);
      }
    },
  );

  it('writes the shared state and blocks the next owner-token read after a secondary rate limit', async () => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (_input, init) => {
        const token = new Headers(init?.headers).get('Authorization');
        if (token !== 'Bearer owner-token') {
          throw new Error(`unexpected token ${token}`);
        }
        return secondaryRateLimitResponse();
      });
    const repository = new GitHubIssueCommentRepository(
      OWNER_TOKEN,
      null,
      noSleep,
      noReadTokens,
    );

    await expect(repository.getCommentsFromIssue(buildIssue())).rejects.toBeInstanceOf(
      GitHubRateLimitError,
    );
    expect(fs.existsSync(secondaryRateLimitStateFilePath())).toBe(true);

    await expect(repository.getCommentsFromIssue(buildIssue())).rejects.toBeInstanceOf(
      GitHubRateLimitError,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
