const mockCheckSecondaryRateLimitBreaker = jest.fn(() => ({
  isBlocked: false,
  resetTimeMs: null,
}));
const mockWriteSecondaryRateLimitState = jest.fn();

jest.mock('./issue/githubSecondaryRateLimitBreaker', () => ({
  checkSecondaryRateLimitBreaker: mockCheckSecondaryRateLimitBreaker,
  writeSecondaryRateLimitState: mockWriteSecondaryRateLimitState,
  secondaryRateLimitStateFilePath: () => '/tmp/comment-cache-write-test.json',
}));

import { GitHubIssueCommentRepository } from './GitHubIssueCommentRepository';
import { Issue } from '../../domain/entities/Issue';

const issueUrl = 'https://github.com/HiromiShikata/test-repo/issues/123';
const cacheKey = 'comments/HiromiShikata/test-repo/123';

const buildIssue = (): Issue => ({
  url: issueUrl,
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

const commentPayload = [
  {
    id: 1001,
    user: { login: 'testuser' },
    body: 'Comment body',
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
  },
];

const cachedPage = (etag: string) => ({
  pages: {
    '1': {
      etag,
      comments: [
        {
          author: 'testuser',
          content: 'Comment body',
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
          id: '1001',
        },
      ],
      hasNextPage: false,
    },
  },
});

const buildCache = (initial: unknown = null) => {
  let value = initial;
  const setSingle = jest.fn<Promise<void>, [string, unknown]>();
  const cache = {
    getSingle: jest.fn<Promise<unknown>, [string]>(async () => value),
    setSingle: setSingle.mockImplementation(async (_key, nextValue) => {
      value = nextValue;
    }),
    withLock: <T>(_key: string, fn: () => Promise<T>): Promise<T> => fn(),
  };
  return { cache, setSingle, getValue: () => value };
};

describe('GitHubIssueCommentRepository comment cache writes', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    mockCheckSecondaryRateLimitBreaker.mockReset();
    mockCheckSecondaryRateLimitBreaker.mockReturnValue({
      isBlocked: false,
      resetTimeMs: null,
    });
    mockWriteSecondaryRateLimitState.mockReset();
  });

  test('completes same-issue cache writes in call order when the first write is slower', async () => {
    const cache = buildCache();
    const completions: number[] = [];
    let writeCount = 0;
    cache.setSingle.mockImplementation(async () => {
      const currentWrite = ++writeCount;
      if (currentWrite === 1) await new Promise((resolve) => setTimeout(resolve, 150));
      completions.push(currentWrite);
    });
    const repository = new GitHubIssueCommentRepository('test-token', cache.cache);
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(commentPayload), {
        status: 200,
        headers: { ETag: '"etag-1"' },
      }),
    ).mockResolvedValueOnce(
      new Response(JSON.stringify(commentPayload), {
        status: 200,
        headers: { ETag: '"etag-1"' },
      }),
    );

    await Promise.all([
      repository.getCommentsFromIssue(buildIssue()),
      repository.getCommentsFromIssue(buildIssue()),
    ]);

    expect(completions).toEqual([1, 2]);
  });

  test('does not rewrite the cache when the fetched page is unchanged', async () => {
    const cache = buildCache(cachedPage('"etag-1"'));
    const repository = new GitHubIssueCommentRepository('test-token', cache.cache);
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(commentPayload), {
        status: 200,
        headers: { ETag: '"etag-1"' },
      }),
    );

    await repository.getCommentsFromIssue(buildIssue());

    expect(cache.setSingle).not.toHaveBeenCalled();
  });

  test('writes merged pages when the fetched page has a different ETag', async () => {
    const cache = buildCache(cachedPage('"etag-old"'));
    const repository = new GitHubIssueCommentRepository('test-token', cache.cache);
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(commentPayload), {
        status: 200,
        headers: { ETag: '"etag-new"' },
      }),
    );

    await repository.getCommentsFromIssue(buildIssue());

    expect(cache.setSingle).toHaveBeenCalledTimes(1);
    expect(cache.setSingle).toHaveBeenCalledWith(cacheKey, cachedPage('"etag-new"'));
  });
});
