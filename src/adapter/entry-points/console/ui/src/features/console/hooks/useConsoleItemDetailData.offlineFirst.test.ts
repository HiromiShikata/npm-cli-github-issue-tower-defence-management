import { renderHook, waitFor } from '@testing-library/react';
import type { ConsoleListItem } from '../logic/types';
import { useConsoleItemDetailData } from './useConsoleItemDetailData';

const item: ConsoleListItem = {
  number: 37080,
  title: 'Offline item',
  url: 'https://github.com/acme/app/issues/37080',
  repo: 'acme/app',
  nameWithOwner: 'acme/app',
  projectItemId: 'PVTI_37080',
  itemId: 'PVTI_37080',
  isPr: false,
  relatedOpenPullRequestUrls: [],
  story: 'Awaiting Owner',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-12-19T00:00:00.000Z',
};

const stored = (body: string, commentBody: string, syncedAt: string) => ({
  projectItemId: item.projectItemId,
  url: item.url,
  isPr: false,
  body,
  commentCount: 1,
  lastCommentId: 1,
  lastCommentUpdatedAt: syncedAt,
  comments: [
    {
      id: 1,
      authorLogin: 'alice',
      body: commentBody,
      createdAt: syncedAt,
      updatedAt: syncedAt,
    },
  ],
  commentsComplete: true,
  relatedOpenPullRequestUrls: ['https://github.com/acme/app/pull/99'],
  syncedAt,
});

describe('useConsoleItemDetailData offline first', () => {
  it('shows an unopened stored sync copy while offline and re-reads after a later sync', async () => {
    let current = stored(
      'first body',
      'first comment',
      '2026-12-19T06:04:00.000Z',
    );
    const listeners = new Set<() => void>();
    const store = {
      readItemDetailByUrl: jest.fn(async () => current),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as never;
    const caches = {
      client: {
        fetchPrFiles: jest.fn(),
        fetchPrCommits: jest.fn(),
        fetchPullRequestStatus: jest.fn(),
        fetchRelatedPrs: jest.fn(),
      },
    } as never;
    const onLineSpy = jest
      .spyOn(window.navigator, 'onLine', 'get')
      .mockReturnValue(false);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, item, null, store, 'acme'),
    );

    await waitFor(() => expect(result.current.body).toBe('first body'));
    expect(result.current.comments).toEqual([
      {
        id: 1,
        author: 'alice',
        body: 'first comment',
        createdAt: '2026-12-19T06:04:00.000Z',
      },
    ]);
    expect(result.current.relatedPullRequests[0]?.pullRequest.url).toBe(
      'https://github.com/acme/app/pull/99',
    );
    expect(result.current.storedCopySyncedAt).toBe('2026-12-19T06:04:00.000Z');

    current = stored(
      'updated body',
      'updated comment',
      '2026-12-19T06:10:00.000Z',
    );
    listeners.forEach((listener) => {
      listener();
    });
    await waitFor(() => expect(result.current.body).toBe('updated body'));
    expect(result.current.comments[0]?.body).toBe('updated comment');
    onLineSpy.mockRestore();
  });

  it('uses the latest sync meta time for an unchanged stored detail row', async () => {
    const store = {
      readItemDetailByUrl: jest.fn(async () =>
        stored('old body', 'old comment', '2026-12-19T06:04:00.000Z'),
      ),
      readSyncMeta: jest.fn(async () => ({
        syncedAt: '2026-12-19T06:10:00.000Z',
        itemCount: 1,
        commentsCompleteCount: 1,
        revision: 2,
      })),
      subscribe: () => () => undefined,
    } as never;
    const caches = {
      client: {
        fetchPrFiles: jest.fn(),
        fetchPrCommits: jest.fn(),
        fetchPullRequestStatus: jest.fn(),
        fetchRelatedPrs: jest.fn(),
      },
    } as never;
    const onLineSpy = jest
      .spyOn(window.navigator, 'onLine', 'get')
      .mockReturnValue(false);

    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, item, null, store, 'acme'),
    );

    await waitFor(() => expect(result.current.body).toBe('old body'));
    expect(result.current.storedCopySyncedAt).toBe('2026-12-19T06:10:00.000Z');
    onLineSpy.mockRestore();
  });

  it('shows the changed files, commits and CI status of a pull request, and of the pull requests related to an issue, from the stored sync copy while offline', async () => {
    const prUrl = 'https://github.com/acme/app/pull/99';
    const info = {
      files: {
        files: [
          { path: 'src/a.ts', additions: 3, deletions: 1, status: 'modified' },
        ],
      },
      commits: {
        commits: [
          {
            sha: 'abc123',
            message: 'fix it',
            author: 'alice',
            authoredAt: '2026-12-19T05:00:00.000Z',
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
    const store = {
      readItemDetailByUrl: jest.fn(async (_pjcode: string, url: string) => ({
        ...stored('body', 'comment', '2026-12-19T06:04:00.000Z'),
        url,
        isPr: url === prUrl,
        relatedOpenPullRequestUrls: url === prUrl ? [] : [prUrl],
        pullRequests: { [prUrl]: info },
      })),
      subscribe: () => () => undefined,
    } as never;
    const fetchNothing = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const caches = {
      client: {
        fetchPrFiles: fetchNothing,
        fetchPrCommits: fetchNothing,
        fetchPullRequestStatus: fetchNothing,
        fetchRelatedPrs: fetchNothing,
      },
    } as never;
    const onLineSpy = jest
      .spyOn(window.navigator, 'onLine', 'get')
      .mockReturnValue(false);

    const pullRequestItem = { ...item, url: prUrl, isPr: true };
    const own = renderHook(() =>
      useConsoleItemDetailData(caches, pullRequestItem, null, store, 'acme'),
    );
    await waitFor(() => expect(own.result.current.files).toHaveLength(1));
    expect(own.result.current.files[0]?.path).toBe('src/a.ts');
    expect(own.result.current.commits[0]?.sha).toBe('abc123');
    expect(own.result.current.pullRequestStatus?.isPassedAllCiJob).toBe(true);
    expect(own.result.current.filesError).toBeNull();

    const related = renderHook(() =>
      useConsoleItemDetailData(caches, item, null, store, 'acme'),
    );
    await waitFor(() =>
      expect(related.result.current.relatedPullRequests[0]?.files).toHaveLength(
        1,
      ),
    );
    expect(
      related.result.current.relatedPullRequests[0]?.commits[0]?.message,
    ).toBe('fix it');
    expect(
      related.result.current.relatedPullRequests[0]?.pullRequest
        .isPassedAllCiJob,
    ).toBe(true);
    expect(fetchNothing).not.toHaveBeenCalled();
    onLineSpy.mockRestore();
  });
});
