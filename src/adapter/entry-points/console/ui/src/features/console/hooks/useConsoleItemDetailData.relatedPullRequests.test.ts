import { renderHook, waitFor } from '@testing-library/react';
import type {
  ConsoleChangedFile,
  ConsoleCommit,
  ConsoleListItem,
  ConsoleRelatedPullRequest,
} from '../logic/types';
import { useConsoleItemDetailData } from './useConsoleItemDetailData';

const pullRequestUrl = 'https://github.com/acme/app/pull/99';

const issueItem: ConsoleListItem = {
  number: 37081,
  title: 'Issue with a pull request',
  url: 'https://github.com/acme/app/issues/37081',
  repo: 'acme/app',
  nameWithOwner: 'acme/app',
  projectItemId: 'PVTI_37081',
  itemId: 'PVTI_37081',
  isPr: false,
  relatedOpenPullRequestUrls: [pullRequestUrl],
  story: 'Awaiting Owner',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-12-19T00:00:00.000Z',
};

const pullRequestItem: ConsoleListItem = {
  ...issueItem,
  title: 'The pull request',
  url: pullRequestUrl,
  isPr: true,
  relatedOpenPullRequestUrls: [],
};

const syncedAt = '2026-12-19T06:04:00.000Z';

const savedPullRequestInfo = {
  files: {
    files: [
      { path: 'src/saved.ts', additions: 3, deletions: 1, status: 'modified' },
    ],
  },
  commits: {
    commits: [
      {
        sha: 'savedsha',
        message: 'saved commit',
        author: 'alice',
        authoredAt: syncedAt,
      },
    ],
  },
  status: {
    found: true,
    status: {
      isConflicted: false,
      mergeableStatus: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
    },
  },
};

const stored = (
  item: ConsoleListItem,
  overrides: Record<string, unknown> = {},
) => ({
  projectItemId: item.projectItemId,
  url: item.url,
  isPr: item.isPr,
  body: 'stored body',
  commentCount: 0,
  lastCommentId: 0,
  lastCommentUpdatedAt: syncedAt,
  comments: [],
  commentsComplete: true,
  relatedOpenPullRequestUrls: item.relatedOpenPullRequestUrls,
  syncedAt,
  ...overrides,
});

const makeStore = (detail: unknown) =>
  ({
    readItemDetailByUrl: jest.fn(async () => detail),
    subscribe: () => () => undefined,
  }) as never;

const makeRelatedPullRequest = (): ConsoleRelatedPullRequest => ({
  url: pullRequestUrl,
  branchName: 'feature/x',
  createdAt: syncedAt,
  isDraft: false,
  isConflicted: false,
  mergeableStatus: 'MERGEABLE',
  isPassedAllCiJob: true,
  isCiStateSuccess: true,
  isResolvedAllReviewComments: true,
  isBranchOutOfDate: false,
  missingRequiredCheckNames: [],
  ciStatusAvailability: 'AVAILABLE',
  summary: null,
});

const freshFile: ConsoleChangedFile = {
  path: 'src/fresh.ts',
  additions: 9,
  deletions: 2,
  status: 'added',
  patch: null,
  rawUrl: null,
};

const freshCommit: ConsoleCommit = {
  sha: 'freshsha',
  message: 'fresh commit',
  author: 'bob',
  authoredAt: '2026-12-19T07:00:00.000Z',
};

const makeCaches = (
  overrides: Partial<Record<string, jest.Mock>> = {},
): never =>
  ({
    client: {
      fetchPrFiles: jest.fn(async () => [freshFile]),
      fetchPrCommits: jest.fn(async () => [freshCommit]),
      fetchPullRequestStatus: jest.fn(),
      fetchRelatedPrs: jest.fn(async () => [makeRelatedPullRequest()]),
      ...overrides,
    },
  }) as never;

describe('useConsoleItemDetailData related pull requests', () => {
  it('exposes the failure to read the related pull requests of an issue item', async () => {
    const caches = makeCaches({
      fetchRelatedPrs: jest.fn(async () => {
        throw new Error('related pull requests are unavailable');
      }),
    });
    const store = makeStore(stored(issueItem));
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem, null, store, 'acme'),
    );

    await waitFor(() =>
      expect(result.current.relatedPullRequestsError).toBe(
        'related pull requests are unavailable',
      ),
    );
  });

  it('exposes the failure to read the status of a pull request item', async () => {
    const caches = makeCaches({
      fetchPullRequestStatus: jest.fn(async () => {
        throw new Error('status is unavailable');
      }),
    });
    const store = makeStore(stored(pullRequestItem));
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, pullRequestItem, null, store, 'acme'),
    );

    await waitFor(() =>
      expect(result.current.pullRequestStatusError).toBe(
        'status is unavailable',
      ),
    );
    expect(result.current.filesError).toBe('status is unavailable');
    expect(result.current.commitsError).toBe('status is unavailable');
    expect(result.current.pullRequestStatus).toBeNull();
    expect(result.current.filesAreLoading).toBe(false);
  });

  it('reads no pull request status for an issue item', async () => {
    const fetchPullRequestStatus = jest.fn();
    const caches = makeCaches({ fetchPullRequestStatus });
    const store = makeStore(stored(issueItem));
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem, null, store, 'acme'),
    );

    await waitFor(() =>
      expect(result.current.relatedPullRequests).toHaveLength(1),
    );
    expect(fetchPullRequestStatus).not.toHaveBeenCalled();
    expect(result.current.pullRequestStatus).toBeNull();
    expect(result.current.pullRequestStatusError).toBeNull();
  });

  it('reads no related pull requests for an issue the board lists no open pull request for', async () => {
    const issueWithoutPullRequest = {
      ...issueItem,
      relatedOpenPullRequestUrls: [],
    };
    const fetchRelatedPrs = jest.fn();
    const caches = makeCaches({ fetchRelatedPrs });
    const store = makeStore(stored(issueWithoutPullRequest));
    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        issueWithoutPullRequest,
        null,
        store,
        'acme',
      ),
    );

    await waitFor(() => expect(result.current.body).toBe('stored body'));
    expect(fetchRelatedPrs).not.toHaveBeenCalled();
    expect(result.current.relatedPullRequests).toEqual([]);
    expect(result.current.relatedPullRequestsError).toBeNull();
  });

  it('returns the defaults when no item is selected', async () => {
    const caches = makeCaches();
    const store = makeStore(null);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, null, null, store, 'acme'),
    );

    await waitFor(() => expect(result.current.state).toBeNull());
    expect(result.current.body).toBe('');
    expect(result.current.comments).toEqual([]);
    expect(result.current.files).toEqual([]);
    expect(result.current.commits).toEqual([]);
    expect(result.current.relatedPullRequests).toEqual([]);
    expect(result.current.bodyError).toBeNull();
    expect(result.current.storedCopySyncedAt).toBeNull();
  });

  it('keeps the saved related pull request files and commits when a newer read fails', async () => {
    const caches = makeCaches({
      fetchRelatedPrs: jest.fn(async () => {
        throw new Error('offline');
      }),
    });
    const store = makeStore(
      stored(issueItem, {
        pullRequests: { [pullRequestUrl]: savedPullRequestInfo },
      }),
    );
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem, null, store, 'acme'),
    );

    await waitFor(() =>
      expect(result.current.relatedPullRequestsError).toBe('offline'),
    );
    expect(result.current.relatedPullRequests).toHaveLength(1);
    expect(result.current.relatedPullRequests[0]?.files[0]?.path).toBe(
      'src/saved.ts',
    );
    expect(result.current.relatedPullRequests[0]?.commits[0]?.sha).toBe(
      'savedsha',
    );
  });

  it('replaces the saved related pull request files and commits with the newer response', async () => {
    const caches = makeCaches();
    const store = makeStore(
      stored(issueItem, {
        pullRequests: { [pullRequestUrl]: savedPullRequestInfo },
      }),
    );
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem, null, store, 'acme'),
    );

    await waitFor(() =>
      expect(result.current.relatedPullRequests[0]?.files[0]?.path).toBe(
        'src/fresh.ts',
      ),
    );
    expect(result.current.relatedPullRequests[0]?.commits).toEqual([
      freshCommit,
    ]);
    expect(result.current.relatedPullRequests[0]?.filesError).toBeNull();
    expect(result.current.relatedPullRequestsError).toBeNull();
  });
});
