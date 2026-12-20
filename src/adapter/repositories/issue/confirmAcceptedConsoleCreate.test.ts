import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { mock } from 'jest-mock-extended';
import type { RateLimitQueuedWrite } from './rateLimitWriteQueue';
import { confirmAcceptedConsoleCreate } from './rateLimitWriteConfirmation';

const ATTEMPTED_AT = '2026-12-20T15:00:00.700Z';
const ISSUE_URL = 'https://github.com/example-owner/example-repo/issues/42';
const COMMENT_BODY = 'queued comment body';

const queuedWrite = (
  method: string,
  args: unknown[],
): RateLimitQueuedWrite => ({
  id: 'queued-write-1',
  tokenKey: 'token-key',
  method,
  args,
  enqueuedAt: ATTEMPTED_AT,
  rateLimitResetAt: null,
  resendAttempts: 0,
  attemptedAt: ATTEMPTED_AT,
});

const issue = (title: string, createdAt: string): Issue => ({
  nameWithOwner: 'example-owner/example-repo',
  number: 42,
  title,
  state: 'OPEN',
  status: null,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: ISSUE_URL,
  assignees: [],
  labels: [],
  org: 'example-owner',
  repo: 'example-repo',
  body: '',
  itemId: 'item-42',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(createdAt),
  author: 'example-user',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

type FakeRepositoryOptions = {
  searchResults?: { url: string; title: string; number: string }[];
  issuesByUrl?: Map<string, Issue>;
  comments?: { id: number; author: string; body: string; createdAt: Date }[];
  issueReadError?: Error;
  commentReadError?: Error;
  pullRequestReviewComments?: {
    path: string;
    line: number;
    side: 'LEFT' | 'RIGHT';
    body: string;
    createdAt: Date;
  }[];
};

const fakeRepository = ({
  searchResults = [],
  issuesByUrl = new Map(),
  comments = [],
  issueReadError,
  commentReadError,
  pullRequestReviewComments = [],
}: FakeRepositoryOptions): IssueRepository =>
  (() => {
    const repository = mock<IssueRepository>();
    repository.searchIssue.mockResolvedValue(searchResults);
    repository.getIssueByUrl.mockImplementation(async (url) => {
      if (issueReadError) throw issueReadError;
      return issuesByUrl.get(url) ?? null;
    });
    repository.getIssueOrPullRequestComments.mockImplementation(async () => {
      if (commentReadError) throw commentReadError;
      return comments;
    });
    (
      repository as IssueRepository & {
        listPullRequestReviewComments: (
          pullRequestUrl: string,
        ) => Promise<FakeRepositoryOptions['pullRequestReviewComments']>;
      }
    ).listPullRequestReviewComments = jest
      .fn()
      .mockResolvedValue(pullRequestReviewComments);
    return repository;
  })();

const resolveRepository =
  (repository: IssueRepository) =>
  (_tokenKey: string): IssueRepository =>
    repository;

describe('confirmAcceptedConsoleCreate', () => {
  test.each([
    {
      name: 'finds a same-title issue created after the attempt',
      searchResults: [{ url: ISSUE_URL, title: 'queued issue', number: '42' }],
      issuesByUrl: new Map([
        [ISSUE_URL, issue('queued issue', '2026-12-20T15:00:01Z')],
      ]),
      expected: true,
    },
    {
      name: 'returns false when no issue matches',
      searchResults: [],
      expected: false,
    },
    {
      name: 'returns false for a matching issue created before the attempt',
      searchResults: [{ url: ISSUE_URL, title: 'queued issue', number: '42' }],
      issuesByUrl: new Map([
        [ISSUE_URL, issue('queued issue', '2026-12-20T14:59:59Z')],
      ]),
      expected: false,
    },
  ])(
    'createNewIssue $name',
    async ({ searchResults, issuesByUrl, expected }) => {
      const repository = fakeRepository({ searchResults, issuesByUrl });
      await expect(
        confirmAcceptedConsoleCreate(
          queuedWrite('createNewIssue', [
            'example-owner',
            'example-repo',
            'queued issue',
            'body',
            [],
            [],
          ]),
          resolveRepository(repository),
        ),
      ).resolves.toBe(expected);
    },
  );

  test.each([
    {
      name: 'matching review comment created at or after the attempt',
      comments: [
        {
          path: 'src/a.ts',
          line: 7,
          side: 'RIGHT' as const,
          body: COMMENT_BODY,
          createdAt: new Date('2026-12-20T15:00:01Z'),
        },
      ],
      expected: true,
    },
    {
      name: 'review comment body mismatch',
      comments: [
        {
          path: 'src/a.ts',
          line: 7,
          side: 'RIGHT' as const,
          body: 'different body',
          createdAt: new Date('2026-12-20T15:00:01Z'),
        },
      ],
      expected: false,
    },
    {
      name: 'matching review comment created before the attempt',
      comments: [
        {
          path: 'src/a.ts',
          line: 7,
          side: 'RIGHT' as const,
          body: COMMENT_BODY,
          createdAt: new Date('2026-12-20T14:59:59Z'),
        },
      ],
      expected: false,
    },
  ])(
    'createPullRequestReviewComment returns $expected for $name',
    async ({ comments, expected }) => {
      const repository = fakeRepository({
        pullRequestReviewComments: comments,
      });
      await expect(
        confirmAcceptedConsoleCreate(
          queuedWrite('createPullRequestReviewComment', [
            ISSUE_URL,
            'src/a.ts',
            7,
            'RIGHT',
            COMMENT_BODY,
          ]),
          resolveRepository(repository),
        ),
      ).resolves.toBe(expected);
    },
  );

  test.each([
    {
      name: 'createComment',
      args: [{ url: ISSUE_URL }, COMMENT_BODY],
    },
    {
      name: 'createCommentByUrl',
      args: [ISSUE_URL, COMMENT_BODY],
    },
  ])(
    '$name returns true for an identical comment created at or after the attempt',
    async ({ name, args }) => {
      const repository = fakeRepository({
        comments: [
          {
            id: 1,
            author: 'example-user',
            body: COMMENT_BODY,
            createdAt: new Date('2026-12-20T15:00:00Z'),
          },
        ],
      });
      await expect(
        confirmAcceptedConsoleCreate(
          queuedWrite(name, args),
          resolveRepository(repository),
        ),
      ).resolves.toBe(true);
    },
  );

  test.each([
    {
      name: 'different body only',
      comments: [
        {
          id: 1,
          author: 'example-user',
          body: 'different body',
          createdAt: new Date('2026-12-20T15:00:01Z'),
        },
      ],
      expected: false,
    },
    {
      name: 'identical body created before the attempt',
      comments: [
        {
          id: 1,
          author: 'example-user',
          body: COMMENT_BODY,
          createdAt: new Date('2026-12-20T14:59:59Z'),
        },
      ],
      expected: false,
    },
  ])(
    'comment confirmation returns false for $name',
    async ({ comments, expected }) => {
      const repository = fakeRepository({ comments });
      await expect(
        confirmAcceptedConsoleCreate(
          queuedWrite('createCommentByUrl', [ISSUE_URL, COMMENT_BODY]),
          resolveRepository(repository),
        ),
      ).resolves.toBe(expected);
    },
  );

  test('propagates a comment read error so the queued entry remains queued', async () => {
    const readError = new Error('comment read failed');
    const repository = fakeRepository({ commentReadError: readError });
    await expect(
      confirmAcceptedConsoleCreate(
        queuedWrite('createCommentByUrl', [ISSUE_URL, COMMENT_BODY]),
        resolveRepository(repository),
      ),
    ).rejects.toBe(readError);
  });

  test('returns false for an unsupported method name', async () => {
    const repository = fakeRepository({ comments: [] });
    await expect(
      confirmAcceptedConsoleCreate(
        queuedWrite('unsupportedMethod', [ISSUE_URL, COMMENT_BODY]),
        resolveRepository(repository),
      ),
    ).resolves.toBe(false);
  });
});
