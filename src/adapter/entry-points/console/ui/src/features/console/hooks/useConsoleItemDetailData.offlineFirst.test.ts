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
});
