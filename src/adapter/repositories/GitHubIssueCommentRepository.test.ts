const mockCheckSecondaryRateLimitBreaker = jest.fn(
  (): { isBlocked: boolean; resetTimeMs: number | null } => ({
    isBlocked: false,
    resetTimeMs: null,
  }),
);
const mockWriteSecondaryRateLimitState = jest.fn();

jest.mock('./issue/githubSecondaryRateLimitBreaker', () => ({
  checkSecondaryRateLimitBreaker: mockCheckSecondaryRateLimitBreaker,
  writeSecondaryRateLimitState: mockWriteSecondaryRateLimitState,
  secondaryRateLimitStateFilePath: () =>
    '/tmp/test-comment-repo-breaker-state.json',
}));

import type { Issue } from '../../domain/entities/Issue';
import {
  GitHubCommentCreateHttpError,
  GitHubCommentFetchHttpError,
  GitHubIssueCommentRepository,
} from './GitHubIssueCommentRepository';

const buildIssue = (url: string): Issue => ({
  url,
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

const TEST_URL = 'https://github.com/HiromiShikata/test-repo/issues/123';
const EXPECTED_REST_URL =
  'https://api.github.com/repos/HiromiShikata/test-repo/issues/123/comments?per_page=100&page=1';

const buildCommentCacheRepository = () => ({
  getSingle: jest.fn<Promise<unknown>, [string]>(),
  setSingle: jest.fn<Promise<void>, [string, unknown]>(),
  withLock: <T>(_key: string, fn: () => Promise<T>): Promise<T> => fn(),
});

type PendingCacheRead = { key: string; resolve: () => void };
type PendingCacheWrite = { key: string; value: unknown; resolve: () => void };

const buildLockFaithfulControllableCommentCacheRepository = () => {
  const store = new Map<string, unknown>();
  const lockQueueEndings = new Map<string, Promise<void>>();
  const pendingReads: PendingCacheRead[] = [];
  const pendingWrites: PendingCacheWrite[] = [];

  const getSingle = (key: string): Promise<unknown> =>
    new Promise<unknown>((resolve) => {
      pendingReads.push({
        key,
        resolve: () => resolve(store.has(key) ? store.get(key) : null),
      });
    });

  const setSingle = <T>(key: string, value: T): Promise<void> =>
    new Promise<void>((resolve) => {
      pendingWrites.push({
        key,
        value,
        resolve: () => {
          store.set(key, value);
          resolve();
        },
      });
    });

  const withLock = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const previousQueueEnding = lockQueueEndings.get(key) ?? Promise.resolve();
    const result = previousQueueEnding.then(() => fn());
    lockQueueEndings.set(
      key,
      result.then(
        () => undefined,
        () => undefined,
      ),
    );
    return result;
  };

  return { getSingle, setSingle, withLock, store, pendingReads, pendingWrites };
};

const isCachedPageWithEtag = (value: unknown): value is { etag: string } => {
  if (typeof value !== 'object' || value === null) return false;
  if (!('etag' in value) || typeof value.etag !== 'string') return false;
  return true;
};

const isCommentPageCacheWithEtags = (
  value: unknown,
): value is { pages: Record<string, { etag: string }> } => {
  if (typeof value !== 'object' || value === null) return false;
  if (
    !('pages' in value) ||
    typeof value.pages !== 'object' ||
    value.pages === null
  )
    return false;
  return Object.values(value.pages).every(isCachedPageWithEtag);
};

describe('GitHubIssueCommentRepository', () => {
  let repository: GitHubIssueCommentRepository;

  beforeEach(() => {
    jest.restoreAllMocks();
    mockCheckSecondaryRateLimitBreaker.mockReset();
    mockCheckSecondaryRateLimitBreaker.mockImplementation(
      (): { isBlocked: boolean; resetTimeMs: number | null } => ({
        isBlocked: false,
        resetTimeMs: null,
      }),
    );
    mockWriteSecondaryRateLimitState.mockReset();
    repository = new GitHubIssueCommentRepository('test-token');
  });

  describe('getCommentsFromIssue', () => {
    it('fetches single page with correct REST endpoint URL and headers, and maps comments correctly', async () => {
      const commentPayloads = [
        {
          id: 1001,
          user: { login: 'testuser' },
          body: 'Comment body',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2024-01-01T00:00:00Z',
        },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response(JSON.stringify(commentPayloads), { status: 200 }),
        );

      const result = await repository.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(EXPECTED_REST_URL, {
        headers: {
          Authorization: 'Bearer test-token',
          Accept: 'application/vnd.github+json',
        },
      });
      expect(result).toEqual([
        {
          author: 'testuser',
          content: 'Comment body',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-01T00:00:00Z'),
          id: '1001',
        },
      ]);
    });

    it('fetches two pages when first response contains rel="next" Link header', async () => {
      const page1Payloads = [
        {
          id: 1002,
          user: { login: 'user1' },
          body: 'Page 1 comment',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2024-01-01T00:00:00Z',
        },
      ];
      const page2Payloads = [
        {
          id: 1003,
          user: { login: 'user2' },
          body: 'Page 2 comment',
          created_at: '2024-01-02T00:00:00Z',
          updated_at: '2024-01-02T00:00:00Z',
        },
      ];

      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(page1Payloads), {
            status: 200,
            headers: {
              Link: '<https://api.github.com/repos/HiromiShikata/test-repo/issues/123/comments?per_page=100&page=2>; rel="next"',
            },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(page2Payloads), { status: 200 }),
        );

      const result = await repository.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy).toHaveBeenNthCalledWith(
        1,
        'https://api.github.com/repos/HiromiShikata/test-repo/issues/123/comments?per_page=100&page=1',
        expect.anything(),
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        'https://api.github.com/repos/HiromiShikata/test-repo/issues/123/comments?per_page=100&page=2',
        expect.anything(),
      );
      expect(result).toEqual([
        {
          author: 'user1',
          content: 'Page 1 comment',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-01T00:00:00Z'),
          id: '1002',
        },
        {
          author: 'user2',
          content: 'Page 2 comment',
          createdAt: new Date('2024-01-02T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
          id: '1003',
        },
      ]);
    });

    it('maps author to empty string when user field is null (ghost user)', async () => {
      const commentPayloads = [
        {
          user: null,
          body: 'Ghost comment',
          created_at: '2024-01-01T00:00:00Z',
        },
      ];
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response(JSON.stringify(commentPayloads), { status: 200 }),
        );

      const result = await repository.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(result[0].author).toBe('');
    });

    it('throws an error including status and statusText when response is non-2xx', async () => {
      const fastSleep = jest.fn().mockResolvedValue(undefined);
      const repoWithFastSleep = new GitHubIssueCommentRepository(
        'test-token',
        null,
        fastSleep,
      );
      jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      await expect(
        repoWithFastSleep.getCommentsFromIssue(buildIssue(TEST_URL)),
      ).rejects.toThrow('404');
      await expect(
        repoWithFastSleep.getCommentsFromIssue(buildIssue(TEST_URL)),
      ).rejects.toThrow('Not Found');
    });

    it('retries on transient 404 and returns comments when subsequent attempt succeeds', async () => {
      const fastSleep = jest.fn().mockResolvedValue(undefined);
      const repoWithFastSleep = new GitHubIssueCommentRepository(
        'test-token',
        null,
        fastSleep,
      );
      const commentPayloads = [
        {
          id: 1004,
          user: { login: 'testuser' },
          body: 'Comment body',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2024-01-01T00:00:00Z',
        },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response('Not Found', { status: 404, statusText: 'Not Found' }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(commentPayloads), { status: 200 }),
        );

      const result = await repoWithFastSleep.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fastSleep).toHaveBeenCalledTimes(1);
      expect(fastSleep).toHaveBeenCalledWith(1000);
      expect(result).toEqual([
        {
          author: 'testuser',
          content: 'Comment body',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-01T00:00:00Z'),
          id: '1004',
        },
      ]);
    });

    it('retries on transient 5xx and returns comments when subsequent attempt succeeds', async () => {
      const fastSleep = jest.fn().mockResolvedValue(undefined);
      const repoWithFastSleep = new GitHubIssueCommentRepository(
        'test-token',
        null,
        fastSleep,
      );
      const commentPayloads = [
        {
          id: 1005,
          user: { login: 'testuser' },
          body: 'Comment body',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2024-01-01T00:00:00Z',
        },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response('Service Unavailable', {
            status: 503,
            statusText: 'Service Unavailable',
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(commentPayloads), { status: 200 }),
        );

      const result = await repoWithFastSleep.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fastSleep).toHaveBeenCalledTimes(1);
      expect(result).toEqual([
        {
          author: 'testuser',
          content: 'Comment body',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-01T00:00:00Z'),
          id: '1005',
        },
      ]);
    });

    it('throws after exhausting 3 retries on persistent 404 with exponential backoff', async () => {
      const fastSleep = jest.fn().mockResolvedValue(undefined);
      const repoWithFastSleep = new GitHubIssueCommentRepository(
        'test-token',
        null,
        fastSleep,
      );
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response('Not Found', { status: 404, statusText: 'Not Found' }),
        );

      await expect(
        repoWithFastSleep.getCommentsFromIssue(buildIssue(TEST_URL)),
      ).rejects.toThrow(
        'Failed to fetch comments from GitHub REST API: 404 Not Found',
      );

      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(fastSleep).toHaveBeenCalledTimes(3);
      expect(fastSleep).toHaveBeenNthCalledWith(1, 1000);
      expect(fastSleep).toHaveBeenNthCalledWith(2, 2000);
      expect(fastSleep).toHaveBeenNthCalledWith(3, 4000);
    });

    it('does not retry on 403 non-transient error and throws immediately', async () => {
      const fastSleep = jest.fn().mockResolvedValue(undefined);
      const repoWithFastSleep = new GitHubIssueCommentRepository(
        'test-token',
        null,
        fastSleep,
      );
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response('Forbidden', { status: 403, statusText: 'Forbidden' }),
        );

      await expect(
        repoWithFastSleep.getCommentsFromIssue(buildIssue(TEST_URL)),
      ).rejects.toThrow(
        'Failed to fetch comments from GitHub REST API: 403 Forbidden',
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fastSleep).not.toHaveBeenCalled();
    });

    it('throws a GitHubCommentFetchHttpError with statusCode 403 on a 403 response', async () => {
      const fastSleep = jest.fn().mockResolvedValue(undefined);
      const repoWithFastSleep = new GitHubIssueCommentRepository(
        'test-token',
        null,
        fastSleep,
      );
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response('Forbidden', { status: 403, statusText: 'Forbidden' }),
        );

      await expect(
        repoWithFastSleep.getCommentsFromIssue(buildIssue(TEST_URL)),
      ).rejects.toBeInstanceOf(GitHubCommentFetchHttpError);
      await expect(
        repoWithFastSleep.getCommentsFromIssue(buildIssue(TEST_URL)),
      ).rejects.toMatchObject({
        statusCode: 403,
        name: 'GitHubCommentFetchHttpError',
      });
    });

    it('caches comments with ETag on first call, sends If-None-Match on second call and returns cached comments on 304', async () => {
      const commentPayloads = [
        {
          id: 1006,
          user: { login: 'testuser' },
          body: 'Cached comment',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2024-01-05T00:00:00Z',
        },
      ];
      const cache = buildCommentCacheRepository();
      cache.getSingle.mockResolvedValue(null);
      cache.setSingle.mockResolvedValue(undefined);
      const repositoryWithCache = new GitHubIssueCommentRepository(
        'test-token',
        cache,
      );

      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify(commentPayloads), {
          status: 200,
          headers: { ETag: '"etag-abc"' },
        }),
      );

      const firstResult = await repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(cache.setSingle).toHaveBeenCalledWith(
        'comments/HiromiShikata/test-repo/123',
        {
          pages: {
            '1': {
              etag: '"etag-abc"',
              comments: [
                {
                  author: 'testuser',
                  content: 'Cached comment',
                  createdAt: '2024-01-01T00:00:00.000Z',
                  updatedAt: '2024-01-05T00:00:00.000Z',
                  id: '1006',
                },
              ],
              hasNextPage: false,
            },
          },
        },
      );
      expect(firstResult).toEqual([
        {
          author: 'testuser',
          content: 'Cached comment',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-05T00:00:00Z'),
          id: '1006',
        },
      ]);

      cache.getSingle.mockResolvedValue({
        pages: {
          '1': {
            etag: '"etag-abc"',
            comments: [
              {
                author: 'testuser',
                content: 'Cached comment',
                createdAt: '2024-01-01T00:00:00.000Z',
                updatedAt: '2024-01-05T00:00:00.000Z',
              },
            ],
            hasNextPage: false,
          },
        },
      });
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 304 }));

      const secondResult = await repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(fetchSpy).toHaveBeenCalledWith(EXPECTED_REST_URL, {
        headers: {
          Authorization: 'Bearer test-token',
          Accept: 'application/vnd.github+json',
          'If-None-Match': '"etag-abc"',
        },
      });
      expect(secondResult).toEqual([
        {
          author: 'testuser',
          content: 'Cached comment',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-05T00:00:00Z'),
        },
      ]);
    });

    it('treats old cache format (without pages) as a cache miss and fetches fresh', async () => {
      const newCommentPayloads = [
        {
          id: 1007,
          user: { login: 'user-new' },
          body: 'New comment',
          created_at: '2024-02-01T00:00:00Z',
          updated_at: '2024-02-01T00:00:00Z',
        },
      ];
      const cache = buildCommentCacheRepository();
      cache.getSingle.mockResolvedValue({
        etag: '"etag-old"',
        comments: [
          {
            author: 'user-old',
            content: 'Old comment',
            createdAt: '2024-01-01T00:00:00.000Z',
          },
        ],
      });
      cache.setSingle.mockResolvedValue(undefined);
      const repositoryWithCache = new GitHubIssueCommentRepository(
        'test-token',
        cache,
      );

      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify(newCommentPayloads), {
          status: 200,
          headers: { ETag: '"etag-new"' },
        }),
      );

      const result = await repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(result).toEqual([
        {
          author: 'user-new',
          content: 'New comment',
          createdAt: new Date('2024-02-01T00:00:00Z'),
          updatedAt: new Date('2024-02-01T00:00:00Z'),
          id: '1007',
        },
      ]);
      expect(cache.setSingle).toHaveBeenCalledWith(
        'comments/HiromiShikata/test-repo/123',
        {
          pages: {
            '1': {
              etag: '"etag-new"',
              comments: [
                {
                  author: 'user-new',
                  content: 'New comment',
                  createdAt: '2024-02-01T00:00:00.000Z',
                  updatedAt: '2024-02-01T00:00:00.000Z',
                  id: '1007',
                },
              ],
              hasNextPage: false,
            },
          },
        },
      );
    });

    it('fetches page 2 when page 1 returns 304 (per-page ETag cache regression)', async () => {
      const page2Comments = [
        {
          id: 1008,
          user: { login: 'user2' },
          body: 'New comment on page 2',
          created_at: '2024-01-02T00:00:00Z',
          updated_at: '2024-01-02T00:00:00Z',
        },
      ];

      const cache = buildCommentCacheRepository();
      cache.getSingle.mockResolvedValue({
        pages: {
          '1': {
            etag: '"etag-page1"',
            comments: [
              {
                author: 'user1',
                content: 'Page 1 comment',
                createdAt: '2024-01-01T00:00:00.000Z',
                updatedAt: '2024-01-01T00:00:00.000Z',
              },
            ],
            hasNextPage: true,
          },
        },
      });
      cache.setSingle.mockResolvedValue(undefined);
      const repositoryWithCache = new GitHubIssueCommentRepository(
        'test-token',
        cache,
      );

      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 304 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify(page2Comments), {
            status: 200,
            headers: { ETag: '"etag-page2"' },
          }),
        );

      const result = await repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(result).toEqual([
        {
          author: 'user1',
          content: 'Page 1 comment',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-01T00:00:00Z'),
        },
        {
          author: 'user2',
          content: 'New comment on page 2',
          createdAt: new Date('2024-01-02T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
          id: '1008',
        },
      ]);
    });

    it('leaves behaviour unchanged when commentCacheRepository is null', async () => {
      const commentPayloads = [
        {
          id: 1009,
          user: { login: 'testuser' },
          body: 'Comment body',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2024-01-01T00:00:00Z',
        },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response(JSON.stringify(commentPayloads), { status: 200 }),
        );

      const result = await repository.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(fetchSpy).toHaveBeenCalledWith(EXPECTED_REST_URL, {
        headers: {
          Authorization: 'Bearer test-token',
          Accept: 'application/vnd.github+json',
        },
      });
      expect(result).toEqual([
        {
          author: 'testuser',
          content: 'Comment body',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-01T00:00:00Z'),
          id: '1009',
        },
      ]);
    });

    it('writes cache only after all pages are fetched for multi-page responses', async () => {
      const page1Payloads = [
        {
          id: 1010,
          user: { login: 'user1' },
          body: 'Page 1 comment',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2024-01-01T00:00:00Z',
        },
      ];
      const page2Payloads = [
        {
          id: 1011,
          user: { login: 'user2' },
          body: 'Page 2 comment',
          created_at: '2024-01-02T00:00:00Z',
          updated_at: '2024-01-02T00:00:00Z',
        },
      ];
      const cache = buildCommentCacheRepository();
      cache.getSingle.mockResolvedValue(null);
      cache.setSingle.mockResolvedValue(undefined);
      const repositoryWithCache = new GitHubIssueCommentRepository(
        'test-token',
        cache,
      );

      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(page1Payloads), {
            status: 200,
            headers: {
              ETag: '"etag-page1"',
              Link: '<https://api.github.com/repos/HiromiShikata/test-repo/issues/123/comments?per_page=100&page=2>; rel="next"',
            },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(page2Payloads), { status: 200 }),
        );

      const result = await repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(result).toEqual([
        {
          author: 'user1',
          content: 'Page 1 comment',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-01T00:00:00Z'),
          id: '1010',
        },
        {
          author: 'user2',
          content: 'Page 2 comment',
          createdAt: new Date('2024-01-02T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
          id: '1011',
        },
      ]);
      expect(cache.setSingle).toHaveBeenCalledTimes(1);
      expect(cache.setSingle).toHaveBeenCalledWith(
        'comments/HiromiShikata/test-repo/123',
        {
          pages: {
            '1': {
              etag: '"etag-page1"',
              comments: [
                {
                  author: 'user1',
                  content: 'Page 1 comment',
                  createdAt: '2024-01-01T00:00:00.000Z',
                  updatedAt: '2024-01-01T00:00:00.000Z',
                  id: '1010',
                },
              ],
              hasNextPage: true,
            },
          },
        },
      );
    });

    it('all pages returning 304 yields full cached comments without calling setSingle', async () => {
      const cache = buildCommentCacheRepository();
      cache.getSingle.mockResolvedValue({
        pages: {
          '1': {
            etag: '"etag-p1"',
            comments: [
              {
                author: 'user1',
                content: 'Page 1 comment',
                createdAt: '2024-01-01T00:00:00.000Z',
                updatedAt: '2024-01-01T00:00:00.000Z',
              },
            ],
            hasNextPage: true,
          },
          '2': {
            etag: '"etag-p2"',
            comments: [
              {
                author: 'user2',
                content: 'Page 2 comment',
                createdAt: '2024-01-02T00:00:00.000Z',
                updatedAt: '2024-01-02T00:00:00.000Z',
              },
            ],
            hasNextPage: false,
          },
        },
      });
      cache.setSingle.mockResolvedValue(undefined);
      const repositoryWithCache = new GitHubIssueCommentRepository(
        'test-token',
        cache,
      );

      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 304 }))
        .mockResolvedValueOnce(new Response(null, { status: 304 }));

      const result = await repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(result).toEqual([
        {
          author: 'user1',
          content: 'Page 1 comment',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-01T00:00:00Z'),
        },
        {
          author: 'user2',
          content: 'Page 2 comment',
          createdAt: new Date('2024-01-02T00:00:00Z'),
          updatedAt: new Date('2024-01-02T00:00:00Z'),
        },
      ]);
      expect(cache.setSingle).not.toHaveBeenCalled();
    });

    it('fetches next page when cached page has exactly 100 comments and hasNextPage is false but 304 received (full-page boundary regression)', async () => {
      const cachedComments = Array.from({ length: 100 }, (_, i) => ({
        author: `user${i}`,
        content: `Cached comment ${i}`,
        createdAt: `2024-01-01T00:00:00.000Z`,
        updatedAt: `2024-01-01T00:00:00.000Z`,
      }));
      const newCommentPayload = [
        {
          id: 1012,
          user: { login: 'user-new' },
          body: 'New comment on page 2',
          created_at: '2024-02-01T00:00:00Z',
          updated_at: '2024-02-01T00:00:00Z',
        },
      ];

      const cache = buildCommentCacheRepository();
      cache.getSingle.mockResolvedValue({
        pages: {
          '1': {
            etag: '"etag-full-page"',
            comments: cachedComments,
            hasNextPage: false,
          },
        },
      });
      cache.setSingle.mockResolvedValue(undefined);
      const repositoryWithCache = new GitHubIssueCommentRepository(
        'test-token',
        cache,
      );

      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 304 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify(newCommentPayload), {
            status: 200,
            headers: { ETag: '"etag-page2"' },
          }),
        );

      const result = await repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(result).toHaveLength(101);
      expect(result[0]).toEqual({
        author: 'user0',
        content: 'Cached comment 0',
        createdAt: new Date('2024-01-01T00:00:00.000Z'),
        updatedAt: new Date('2024-01-01T00:00:00.000Z'),
      });
      expect(result[100]).toEqual({
        author: 'user-new',
        content: 'New comment on page 2',
        createdAt: new Date('2024-02-01T00:00:00Z'),
        updatedAt: new Date('2024-02-01T00:00:00Z'),
        id: '1012',
      });
    });

    it('does not fetch next page when cached page has fewer than 100 comments and hasNextPage is false and 304 received', async () => {
      const cachedComments = Array.from({ length: 50 }, (_, i) => ({
        author: `user${i}`,
        content: `Cached comment ${i}`,
        createdAt: `2024-01-01T00:00:00.000Z`,
        updatedAt: `2024-01-01T00:00:00.000Z`,
      }));

      const cache = buildCommentCacheRepository();
      cache.getSingle.mockResolvedValue({
        pages: {
          '1': {
            etag: '"etag-partial-page"',
            comments: cachedComments,
            hasNextPage: false,
          },
        },
      });
      cache.setSingle.mockResolvedValue(undefined);
      const repositoryWithCache = new GitHubIssueCommentRepository(
        'test-token',
        cache,
      );

      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 304 }));

      const result = await repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(50);
    });

    it('treats a cached page whose comments lack updatedAt as an invalid cache entry and refetches fresh data without sending If-None-Match', async () => {
      const cache = buildCommentCacheRepository();
      cache.getSingle.mockResolvedValue({
        pages: {
          '1': {
            etag: '"etag-legacy"',
            comments: [
              {
                author: 'user1',
                content: 'Legacy cached comment without updatedAt',
                createdAt: '2024-01-01T00:00:00.000Z',
              },
            ],
            hasNextPage: false,
          },
        },
      });
      cache.setSingle.mockResolvedValue(undefined);
      const repositoryWithCache = new GitHubIssueCommentRepository(
        'test-token',
        cache,
      );

      const freshCommentPayloads = [
        {
          id: 2001,
          user: { login: 'user-fresh' },
          body: 'Freshly fetched comment',
          created_at: '2024-03-01T00:00:00Z',
          updated_at: '2024-03-01T00:00:00Z',
        },
      ];
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify(freshCommentPayloads), {
          status: 200,
          headers: { ETag: '"etag-fresh"' },
        }),
      );

      const result = await repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(EXPECTED_REST_URL, {
        headers: {
          Authorization: 'Bearer test-token',
          Accept: 'application/vnd.github+json',
        },
      });
      expect(result.map((c) => c.content)).toEqual(['Freshly fetched comment']);
    });

    it('blocks the second concurrent call from reading the comment cache until the first call finishes writing it, preserving both pages', async () => {
      const cacheKey = 'comments/HiromiShikata/test-repo/123';
      const cache = buildLockFaithfulControllableCommentCacheRepository();
      cache.store.set(cacheKey, {
        pages: {
          '1': {
            etag: '"etag-p1-orig"',
            comments: [
              {
                author: 'user1',
                content: 'Page 1 original comment',
                createdAt: '2024-01-01T00:00:00.000Z',
                updatedAt: '2024-01-01T00:00:00.000Z',
              },
            ],
            hasNextPage: true,
          },
          '2': {
            etag: '"etag-p2-orig"',
            comments: [
              {
                author: 'user2',
                content: 'Page 2 original comment',
                createdAt: '2024-01-02T00:00:00.000Z',
                updatedAt: '2024-01-02T00:00:00.000Z',
              },
            ],
            hasNextPage: false,
          },
        },
      });
      const repositoryWithCache = new GitHubIssueCommentRepository(
        'test-token',
        cache,
      );

      const pendingFetchRequests: {
        url: string;
        resolve: (response: Response) => void;
      }[] = [];
      jest.spyOn(global, 'fetch').mockImplementation(
        (url) =>
          new Promise<Response>((resolve) => {
            const urlString =
              typeof url === 'string'
                ? url
                : url instanceof URL
                  ? url.href
                  : url.url;
            pendingFetchRequests.push({ url: urlString, resolve });
          }),
      );

      const flushMicrotasksUntil = async (
        predicate: () => boolean,
      ): Promise<void> => {
        for (let attempt = 0; attempt < 50; attempt++) {
          if (predicate()) return;
          await Promise.resolve();
        }
        if (!predicate()) {
          throw new Error(
            'timed out flushing microtasks while waiting for a pending fetch or cache operation',
          );
        }
      };
      const flushMicrotasksRepeatedly = async (
        iterationCount: number,
      ): Promise<void> => {
        for (let i = 0; i < iterationCount; i++) {
          await Promise.resolve();
        }
      };

      const callAPromise = repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );
      await flushMicrotasksUntil(() => cache.pendingReads.length === 1);
      cache.pendingReads[0].resolve();

      await flushMicrotasksUntil(() => pendingFetchRequests.length === 1);
      const callAPage1Request = pendingFetchRequests[0];

      const callBPromise = repositoryWithCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );
      await flushMicrotasksUntil(() => cache.pendingReads.length === 2);
      cache.pendingReads[1].resolve();

      await flushMicrotasksUntil(() => pendingFetchRequests.length === 2);
      const callBPage1Request = pendingFetchRequests[1];

      callAPage1Request.resolve(new Response(null, { status: 304 }));
      await flushMicrotasksUntil(() => pendingFetchRequests.length === 3);
      const callAPage2Request = pendingFetchRequests[2];

      callBPage1Request.resolve(
        new Response(
          JSON.stringify([
            {
              id: 3001,
              user: { login: 'user1-updated' },
              body: 'Page 1 updated comment',
              created_at: '2024-01-01T00:00:00Z',
              updated_at: '2024-01-01T00:00:00Z',
            },
          ]),
          {
            status: 200,
            headers: {
              ETag: '"etag-p1-new"',
              Link: '<https://api.github.com/repos/HiromiShikata/test-repo/issues/123/comments?per_page=100&page=2>; rel="next"',
            },
          },
        ),
      );
      await flushMicrotasksUntil(() => pendingFetchRequests.length === 4);
      const callBPage2Request = pendingFetchRequests[3];

      callAPage2Request.resolve(
        new Response(
          JSON.stringify([
            {
              id: 3002,
              user: { login: 'user2-updated' },
              body: 'Page 2 updated comment',
              created_at: '2024-01-02T00:00:00Z',
              updated_at: '2024-01-02T00:00:00Z',
            },
          ]),
          {
            status: 200,
            headers: { ETag: '"etag-p2-new"' },
          },
        ),
      );
      callBPage2Request.resolve(new Response(null, { status: 304 }));

      await flushMicrotasksRepeatedly(50);
      expect(cache.pendingReads.length).toBe(3);
      expect(cache.pendingWrites.length).toBe(0);

      const firstAdmittedCallRead = cache.pendingReads[2];
      firstAdmittedCallRead.resolve();
      await flushMicrotasksUntil(() => cache.pendingWrites.length === 1);

      await flushMicrotasksRepeatedly(50);
      expect(cache.pendingReads.length).toBe(3);

      const firstAdmittedCallWrite = cache.pendingWrites[0];
      firstAdmittedCallWrite.resolve();

      await flushMicrotasksUntil(() => cache.pendingReads.length === 4);
      const secondAdmittedCallRead = cache.pendingReads[3];
      secondAdmittedCallRead.resolve();

      await flushMicrotasksUntil(() => cache.pendingWrites.length === 2);
      const secondAdmittedCallWrite = cache.pendingWrites[1];
      secondAdmittedCallWrite.resolve();

      await Promise.all([callAPromise, callBPromise]);

      const finalCache = cache.store.get(cacheKey);
      if (!isCommentPageCacheWithEtags(finalCache)) {
        throw new Error(
          'expected the cache to have been written with a pages record',
        );
      }
      expect(finalCache.pages['1'].etag).toBe('"etag-p1-new"');
      expect(finalCache.pages['2'].etag).toBe('"etag-p2-new"');
    });

    it('re-reads and writes the page cache inside withLock on the per-issue cache key, using a separate key for each issue', async () => {
      type CacheEvent = {
        operation: 'getSingle' | 'setSingle' | 'lock' | 'unlock';
        key: string;
        lockHeldOnKey: string | null;
      };
      const events: CacheEvent[] = [];
      const store = new Map<string, unknown>();
      let lockHeldOnKey: string | null = null;
      const cache = {
        getSingle: async (key: string): Promise<unknown> => {
          events.push({ operation: 'getSingle', key, lockHeldOnKey });
          return store.has(key) ? store.get(key) : null;
        },
        setSingle: async <T>(key: string, value: T): Promise<void> => {
          events.push({ operation: 'setSingle', key, lockHeldOnKey });
          store.set(key, value);
        },
        withLock: async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
          events.push({ operation: 'lock', key, lockHeldOnKey });
          lockHeldOnKey = key;
          try {
            return await fn();
          } finally {
            lockHeldOnKey = null;
            events.push({ operation: 'unlock', key, lockHeldOnKey });
          }
        },
      };
      const repositoryWithCache = new GitHubIssueCommentRepository(
        'test-token',
        cache,
      );
      const buildCommentPayloads = (id: number) => [
        {
          id,
          user: { login: 'testuser' },
          body: 'Comment body',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2024-01-01T00:00:00Z',
        },
      ];
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(buildCommentPayloads(4001)), {
            status: 200,
            headers: { ETag: '"etag-issue-123"' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(buildCommentPayloads(4002)), {
            status: 200,
            headers: { ETag: '"etag-issue-456"' },
          }),
        );
      const firstIssueKey = 'comments/HiromiShikata/test-repo/123';
      const secondIssueKey = 'comments/HiromiShikata/test-repo/456';

      await repositoryWithCache.getCommentsFromIssue(buildIssue(TEST_URL));
      await repositoryWithCache.getCommentsFromIssue(
        buildIssue('https://github.com/HiromiShikata/test-repo/issues/456'),
      );

      expect(events).toEqual([
        { operation: 'getSingle', key: firstIssueKey, lockHeldOnKey: null },
        { operation: 'lock', key: firstIssueKey, lockHeldOnKey: null },
        {
          operation: 'getSingle',
          key: firstIssueKey,
          lockHeldOnKey: firstIssueKey,
        },
        {
          operation: 'setSingle',
          key: firstIssueKey,
          lockHeldOnKey: firstIssueKey,
        },
        { operation: 'unlock', key: firstIssueKey, lockHeldOnKey: null },
        { operation: 'getSingle', key: secondIssueKey, lockHeldOnKey: null },
        { operation: 'lock', key: secondIssueKey, lockHeldOnKey: null },
        {
          operation: 'getSingle',
          key: secondIssueKey,
          lockHeldOnKey: secondIssueKey,
        },
        {
          operation: 'setSingle',
          key: secondIssueKey,
          lockHeldOnKey: secondIssueKey,
        },
        { operation: 'unlock', key: secondIssueKey, lockHeldOnKey: null },
      ]);
      expect(store.has(firstIssueKey)).toBe(true);
      expect(store.has(secondIssueKey)).toBe(true);
    });

    it('fetches directly with no lock and caches nothing when commentCacheRepository is null, even if the response carries an ETag', async () => {
      const repositoryWithoutCache = new GitHubIssueCommentRepository(
        'test-token',
        null,
      );
      const commentPayloads = [
        {
          id: 4003,
          user: { login: 'testuser' },
          body: 'Comment body',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2024-01-01T00:00:00Z',
        },
      ];
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify(commentPayloads), {
            status: 200,
            headers: { ETag: '"etag-no-cache"' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(commentPayloads), {
            status: 200,
            headers: { ETag: '"etag-no-cache"' },
          }),
        );
      const expectedComments = [
        {
          author: 'testuser',
          content: 'Comment body',
          createdAt: new Date('2024-01-01T00:00:00Z'),
          updatedAt: new Date('2024-01-01T00:00:00Z'),
          id: '4003',
        },
      ];

      const firstResult = await repositoryWithoutCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );
      const secondResult = await repositoryWithoutCache.getCommentsFromIssue(
        buildIssue(TEST_URL),
      );

      expect(firstResult).toEqual(expectedComments);
      expect(secondResult).toEqual(expectedComments);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy).toHaveBeenNthCalledWith(1, EXPECTED_REST_URL, {
        headers: {
          Authorization: 'Bearer test-token',
          Accept: 'application/vnd.github+json',
        },
      });
      expect(fetchSpy).toHaveBeenNthCalledWith(2, EXPECTED_REST_URL, {
        headers: {
          Authorization: 'Bearer test-token',
          Accept: 'application/vnd.github+json',
        },
      });
    });

    describe('circuit breaker', () => {
      it('issues the GET when the circuit breaker is not blocked', async () => {
        const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response(JSON.stringify([]), {
            status: 200,
          }),
        );

        await repository.getCommentsFromIssue(buildIssue(TEST_URL));

        expect(fetchSpy).toHaveBeenCalledWith(EXPECTED_REST_URL, {
          headers: {
            Authorization: 'Bearer test-token',
            Accept: 'application/vnd.github+json',
          },
        });
      });

      it('throws GitHubRateLimitError and does not issue the GET request when the circuit breaker is open', async () => {
        const resetTimeMs = Date.now() + 90_000;
        mockCheckSecondaryRateLimitBreaker.mockReturnValue({
          isBlocked: true,
          resetTimeMs,
        });

        const fetchSpy = jest.spyOn(global, 'fetch');

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');

        await expect(
          repository.getCommentsFromIssue(buildIssue(TEST_URL)),
        ).rejects.toBeInstanceOf(GitHubRateLimitError);

        expect(fetchSpy).not.toHaveBeenCalled();
      });

      it('writes to the breaker state file and throws GitHubRateLimitError when the GET returns a secondary rate limit response', async () => {
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response(
            'You have exceeded a secondary rate limit and have been temporarily blocked from content creation.',
            {
              status: 403,
              headers: { 'retry-after': '60' },
            },
          ),
        );

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');

        await expect(
          repository.getCommentsFromIssue(buildIssue(TEST_URL)),
        ).rejects.toBeInstanceOf(GitHubRateLimitError);

        expect(mockWriteSecondaryRateLimitState).toHaveBeenCalledTimes(1);
      });
    });

    describe('primary rate limit', () => {
      it('throws GitHubRateLimitError with the reset time from x-ratelimit-reset when the GET returns a primary rate limit response', async () => {
        const resetEpochSeconds = Math.floor(Date.now() / 1000) + 3600;
        const expectedResetIso = new Date(
          resetEpochSeconds * 1000,
        ).toISOString();
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response('', {
            status: 403,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetEpochSeconds),
            },
          }),
        );

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');

        let caughtError: unknown;
        try {
          await repository.getCommentsFromIssue(buildIssue(TEST_URL));
        } catch (error) {
          caughtError = error;
        }

        expect(caughtError).toBeInstanceOf(GitHubRateLimitError);
        if (!(caughtError instanceof GitHubRateLimitError)) {
          throw new Error('expected a GitHubRateLimitError');
        }
        expect(caughtError.rateLimitResetAt).toBe(expectedResetIso);
      });

      it('throws GitHubRateLimitError with the reset time from x-ratelimit-reset when the GET returns a primary rate limit response with a 429 status', async () => {
        const resetEpochSeconds = Math.floor(Date.now() / 1000) + 3600;
        const expectedResetIso = new Date(
          resetEpochSeconds * 1000,
        ).toISOString();
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response('', {
            status: 429,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetEpochSeconds),
            },
          }),
        );

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');

        let caughtError: unknown;
        try {
          await repository.getCommentsFromIssue(buildIssue(TEST_URL));
        } catch (error) {
          caughtError = error;
        }

        expect(caughtError).toBeInstanceOf(GitHubRateLimitError);
        if (!(caughtError instanceof GitHubRateLimitError)) {
          throw new Error('expected a GitHubRateLimitError');
        }
        expect(caughtError.rateLimitResetAt).toBe(expectedResetIso);
      });
    });
  });

  describe('createComment', () => {
    it('posts to the correct REST endpoint with correct headers and body for an issue', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const issue = buildIssue(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );
      await repository.createComment(issue, 'hello world');

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/42/comments',
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer test-token',
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ body: 'hello world' }),
        },
      );
    });

    it('posts to the correct REST endpoint for a pull request', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 2 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const issue = buildIssue(
        'https://github.com/HiromiShikata/test-repository/pull/10',
      );
      await repository.createComment(issue, 'pr comment');

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/10/comments',
        expect.objectContaining({
          method: 'POST',
        }),
      );
    });

    it('throws an error when the POST response is not 2xx', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const issue = buildIssue(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      await expect(
        repository.createComment(issue, 'hello world'),
      ).rejects.toThrow('404');
    });

    it('throws a GitHubCommentCreateHttpError with statusCode 404 and the exact unchanged message on a 404 response', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const issue = buildIssue(
        'https://github.com/HiromiShikata/test-repository/issues/42',
      );

      await expect(
        repository.createComment(issue, 'hello world'),
      ).rejects.toBeInstanceOf(GitHubCommentCreateHttpError);
      await expect(
        repository.createComment(issue, 'hello world'),
      ).rejects.toMatchObject({
        name: 'GitHubCommentCreateHttpError',
        statusCode: 404,
        message: 'Failed to create comment via GitHub REST API: 404 Not Found',
      });
    });

    it('throws a GitHubCommentCreateHttpError with statusCode 500 and the exact unchanged message on a 500 response', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('Internal Server Error', {
          status: 500,
          statusText: 'Internal Server Error',
        }),
      );

      const issue = buildIssue(
        'https://github.com/HiromiShikata/test-repository/issues/43',
      );

      await expect(
        repository.createComment(issue, 'hello world'),
      ).rejects.toBeInstanceOf(GitHubCommentCreateHttpError);
      await expect(
        repository.createComment(issue, 'hello world'),
      ).rejects.toMatchObject({
        name: 'GitHubCommentCreateHttpError',
        statusCode: 500,
        message:
          'Failed to create comment via GitHub REST API: 500 Internal Server Error',
      });
    });

    it('issues exactly one POST per call without a preflight GET', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 3 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const issue = buildIssue(
        'https://github.com/HiromiShikata/test-repository/issues/5',
      );
      await repository.createComment(issue, 'single request');

      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('does not call the GraphQL endpoint', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 4 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const issue = buildIssue(
        'https://github.com/HiromiShikata/test-repository/issues/7',
      );
      await repository.createComment(issue, 'no graphql');

      expect(fetchSpy).not.toHaveBeenCalledWith(
        'https://api.github.com/graphql',
        expect.anything(),
      );
    });

    describe('circuit breaker', () => {
      it('issues the POST when the circuit breaker is not blocked', async () => {
        const fetchSpy = jest
          .spyOn(global, 'fetch')
          .mockResolvedValueOnce(
            new Response(JSON.stringify({ id: 200 }), { status: 201 }),
          );

        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/200',
        );
        await repository.createComment(issue, 'hello from open breaker');

        expect(fetchSpy).toHaveBeenCalledWith(
          expect.stringContaining('/comments'),
          expect.objectContaining({ method: 'POST' }),
        );
      });

      it('throws GitHubRateLimitError and does not issue the POST when the circuit breaker is open', async () => {
        const resetTimeMs = Date.now() + 90_000;
        mockCheckSecondaryRateLimitBreaker.mockReturnValue({
          isBlocked: true,
          resetTimeMs,
        });

        const fetchSpy = jest.spyOn(global, 'fetch');

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');
        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/201',
        );
        await expect(
          repository.createComment(issue, 'blocked by breaker'),
        ).rejects.toBeInstanceOf(GitHubRateLimitError);

        expect(fetchSpy).not.toHaveBeenCalled();
      });

      it('writes to the breaker state file and throws GitHubRateLimitError when the POST returns a secondary rate limit response', async () => {
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response(
            'You have exceeded a secondary rate limit and have been temporarily blocked from content creation.',
            {
              status: 403,
              headers: { 'retry-after': '60' },
            },
          ),
        );

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');
        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/202',
        );
        await expect(
          repository.createComment(issue, 'will be rate limited'),
        ).rejects.toBeInstanceOf(GitHubRateLimitError);

        expect(mockWriteSecondaryRateLimitState).toHaveBeenCalledTimes(1);
      });
    });

    describe('primary rate limit', () => {
      it('throws GitHubRateLimitError with the reset time from x-ratelimit-reset when the POST returns a primary rate limit response', async () => {
        const resetEpochSeconds = Math.floor(Date.now() / 1000) + 3600;
        const expectedResetIso = new Date(
          resetEpochSeconds * 1000,
        ).toISOString();
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response('', {
            status: 403,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetEpochSeconds),
            },
          }),
        );

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');
        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/203',
        );

        let caughtError: unknown;
        try {
          await repository.createComment(issue, 'will hit primary rate limit');
        } catch (error) {
          caughtError = error;
        }

        expect(caughtError).toBeInstanceOf(GitHubRateLimitError);
        if (!(caughtError instanceof GitHubRateLimitError)) {
          throw new Error('expected a GitHubRateLimitError');
        }
        expect(caughtError.rateLimitResetAt).toBe(expectedResetIso);
      });

      it('throws GitHubRateLimitError with the reset time from x-ratelimit-reset when the POST returns a primary rate limit response with a 429 status', async () => {
        const resetEpochSeconds = Math.floor(Date.now() / 1000) + 3600;
        const expectedResetIso = new Date(
          resetEpochSeconds * 1000,
        ).toISOString();
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response('', {
            status: 429,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetEpochSeconds),
            },
          }),
        );

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');
        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/203',
        );

        let caughtError: unknown;
        try {
          await repository.createComment(issue, 'will hit primary rate limit');
        } catch (error) {
          caughtError = error;
        }

        expect(caughtError).toBeInstanceOf(GitHubRateLimitError);
        if (!(caughtError instanceof GitHubRateLimitError)) {
          throw new Error('expected a GitHubRateLimitError');
        }
        expect(caughtError.rateLimitResetAt).toBe(expectedResetIso);
      });
    });
  });

  describe('updateComment', () => {
    it('sends a PATCH to the correct REST endpoint with correct headers and body', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 300 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const issue = buildIssue(
        'https://github.com/HiromiShikata/test-repository/issues/300',
      );
      await repository.updateComment(issue, '9001', 'updated hello world');

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/HiromiShikata/test-repository/issues/comments/9001',
        {
          method: 'PATCH',
          headers: {
            Authorization: 'Bearer test-token',
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ body: 'updated hello world' }),
        },
      );
    });

    it('throws an error when the PATCH response is not 2xx', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        }),
      );

      const issue = buildIssue(
        'https://github.com/HiromiShikata/test-repository/issues/301',
      );

      await expect(
        repository.updateComment(issue, '9002', 'hello world'),
      ).rejects.toThrow('404');
    });

    it('issues exactly one PATCH per call', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 302 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const issue = buildIssue(
        'https://github.com/HiromiShikata/test-repository/issues/302',
      );
      await repository.updateComment(issue, '9003', 'single request');

      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    describe('bounded retry for transient server errors', () => {
      const buildMockSleep = (): jest.Mock<Promise<void>, [number]> =>
        jest.fn<Promise<void>, [number]>().mockResolvedValue(undefined);

      it.each([500, 502, 503, 504])(
        'retries once and succeeds on the next PATCH attempt when the first attempt returns %i, backing off via the injected sleep before retrying',
        async (transientStatus) => {
          const mockSleep = buildMockSleep();
          const retryingRepository = new GitHubIssueCommentRepository(
            'test-token',
            null,
            mockSleep,
          );
          const fetchSpy = jest
            .spyOn(global, 'fetch')
            .mockResolvedValueOnce(
              new Response('Service Unavailable', {
                status: transientStatus,
                statusText: 'Service Unavailable',
              }),
            )
            .mockResolvedValueOnce(
              new Response(JSON.stringify({ id: 400 }), { status: 200 }),
            );

          const issue = buildIssue(
            'https://github.com/HiromiShikata/test-repository/issues/400',
          );
          await retryingRepository.updateComment(
            issue,
            '9100',
            'retried update',
          );

          expect(fetchSpy).toHaveBeenCalledTimes(2);
          expect(mockSleep).toHaveBeenCalledTimes(1);
          expect(mockSleep).toHaveBeenCalledWith(expect.any(Number));
        },
      );

      it('stops retrying once the bounded retry budget is exhausted and throws the plain error carrying the final attempt status and statusText when every attempt returns 503', async () => {
        const mockSleep = buildMockSleep();
        const retryingRepository = new GitHubIssueCommentRepository(
          'test-token',
          null,
          mockSleep,
        );
        const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
          new Response('Service Unavailable', {
            status: 503,
            statusText: 'Service Unavailable',
          }),
        );

        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/401',
        );

        await expect(
          retryingRepository.updateComment(issue, '9101', 'exhausted retries'),
        ).rejects.toThrow(
          'Failed to update comment via GitHub REST API: 503 Service Unavailable',
        );

        expect(fetchSpy).toHaveBeenCalledTimes(4);
        expect(mockSleep).toHaveBeenCalledTimes(3);
      });

      it('does not call sleep and issues exactly one PATCH when the response is a non-transient 404', async () => {
        const mockSleep = buildMockSleep();
        const retryingRepository = new GitHubIssueCommentRepository(
          'test-token',
          null,
          mockSleep,
        );
        const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
          new Response('Not Found', {
            status: 404,
            statusText: 'Not Found',
          }),
        );

        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/402',
        );

        await expect(
          retryingRepository.updateComment(issue, '9102', 'non transient'),
        ).rejects.toThrow(
          'Failed to update comment via GitHub REST API: 404 Not Found',
        );

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(mockSleep).not.toHaveBeenCalled();
      });
    });

    describe('circuit breaker', () => {
      it('issues the PATCH when the circuit breaker is not blocked', async () => {
        const fetchSpy = jest
          .spyOn(global, 'fetch')
          .mockResolvedValueOnce(
            new Response(JSON.stringify({ id: 303 }), { status: 200 }),
          );

        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/303',
        );
        await repository.updateComment(
          issue,
          '9004',
          'hello from open breaker',
        );

        expect(fetchSpy).toHaveBeenCalledWith(
          expect.stringContaining('/comments/9004'),
          expect.objectContaining({ method: 'PATCH' }),
        );
      });

      it('throws GitHubRateLimitError and does not issue the PATCH when the circuit breaker is open', async () => {
        const resetTimeMs = Date.now() + 90_000;
        mockCheckSecondaryRateLimitBreaker.mockReturnValue({
          isBlocked: true,
          resetTimeMs,
        });

        const fetchSpy = jest.spyOn(global, 'fetch');

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');
        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/304',
        );
        await expect(
          repository.updateComment(issue, '9005', 'blocked by breaker'),
        ).rejects.toBeInstanceOf(GitHubRateLimitError);

        expect(fetchSpy).not.toHaveBeenCalled();
      });

      it('writes to the breaker state file and throws GitHubRateLimitError when the PATCH returns a secondary rate limit response', async () => {
        jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response(
            'You have exceeded a secondary rate limit and have been temporarily blocked from content creation.',
            {
              status: 403,
              headers: { 'retry-after': '60' },
            },
          ),
        );

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');
        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/305',
        );
        await expect(
          repository.updateComment(issue, '9006', 'will be rate limited'),
        ).rejects.toBeInstanceOf(GitHubRateLimitError);

        expect(mockWriteSecondaryRateLimitState).toHaveBeenCalledTimes(1);
      });
    });

    describe('primary rate limit', () => {
      it('throws GitHubRateLimitError with the reset time from x-ratelimit-reset when the PATCH returns a primary rate limit response, without entering the bounded retry loop', async () => {
        const resetEpochSeconds = Math.floor(Date.now() / 1000) + 3600;
        const expectedResetIso = new Date(
          resetEpochSeconds * 1000,
        ).toISOString();
        const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response('', {
            status: 403,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetEpochSeconds),
            },
          }),
        );

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');
        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/306',
        );

        let caughtError: unknown;
        try {
          await repository.updateComment(
            issue,
            '9007',
            'will hit primary rate limit',
          );
        } catch (error) {
          caughtError = error;
        }

        expect(caughtError).toBeInstanceOf(GitHubRateLimitError);
        if (!(caughtError instanceof GitHubRateLimitError)) {
          throw new Error('expected a GitHubRateLimitError');
        }
        expect(caughtError.rateLimitResetAt).toBe(expectedResetIso);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      });

      it('throws GitHubRateLimitError with the reset time from x-ratelimit-reset when the PATCH returns a primary rate limit response with a 429 status, without entering the bounded retry loop', async () => {
        const resetEpochSeconds = Math.floor(Date.now() / 1000) + 3600;
        const expectedResetIso = new Date(
          resetEpochSeconds * 1000,
        ).toISOString();
        const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
          new Response('', {
            status: 429,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetEpochSeconds),
            },
          }),
        );

        const { GitHubRateLimitError } =
          await import('./issue/githubRateLimitRetry');
        const issue = buildIssue(
          'https://github.com/HiromiShikata/test-repository/issues/306',
        );

        let caughtError: unknown;
        try {
          await repository.updateComment(
            issue,
            '9007',
            'will hit primary rate limit',
          );
        } catch (error) {
          caughtError = error;
        }

        expect(caughtError).toBeInstanceOf(GitHubRateLimitError);
        if (!(caughtError instanceof GitHubRateLimitError)) {
          throw new Error('expected a GitHubRateLimitError');
        }
        expect(caughtError.rateLimitResetAt).toBe(expectedResetIso);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      });
    });
  });
});
