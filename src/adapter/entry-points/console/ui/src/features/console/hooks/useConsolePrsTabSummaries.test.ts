import { renderHook, waitFor } from '@testing-library/react';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import type { ConsoleOfflineStore } from '../lib/consoleOfflineStore';
import type { ConsoleListItem } from '../logic/types';
import { useConsolePrsTabSummaries } from './useConsolePrsTabSummaries';

const makeItem = (projectItemId: string, number: number): ConsoleListItem => ({
  number,
  title: `Item ${number}`,
  url: `https://github.com/owner/repo/issues/${number}`,
  repo: 'owner/repo',
  nameWithOwner: 'owner/repo',
  projectItemId,
  itemId: projectItemId,
  isPr: false,
  story: '',
  status: 'Awaiting Owner',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-08-31T00:00:00.000Z',
  relatedOpenPullRequestUrls: [],
});

const summaryBody = (goal: string): string => `## Executive Summary
Goal: ${goal}
Remaining work: waiting for review
From: :robot: agent (model)`;

const storedDetail = (url: string, body: string) => ({
  projectItemId: 'unused',
  url,
  isPr: false,
  body: '',
  commentCount: 1,
  lastCommentId: 1,
  lastCommentUpdatedAt: '2026-08-31T01:00:00.000Z',
  comments: [
    {
      id: 1,
      authorLogin: 'bot',
      body,
      createdAt: '2026-08-31T01:00:00.000Z',
      updatedAt: '2026-08-31T01:00:00.000Z',
    },
  ],
  commentsComplete: true,
  relatedOpenPullRequestUrls: [],
  syncedAt: '2026-08-31T01:00:00.000Z',
});

describe('useConsolePrsTabSummaries', () => {
  it('returns an empty map and reads nothing when disabled', async () => {
    const readItemDetailByUrl = jest.fn();
    const subscribe = jest.fn(() => () => undefined);
    const store = {
      readItemDetailByUrl,
      subscribe,
    } as unknown as ConsoleOfflineStore;

    const { result } = renderHook(() =>
      useConsolePrsTabSummaries([makeItem('id-1', 1)], store, 'acme', false),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current).toEqual({});
    expect(readItemDetailByUrl).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('returns the extracted summary of each item from its stored detail', async () => {
    const items = [makeItem('id-1', 1), makeItem('id-2', 2)];
    const store = {
      readItemDetailByUrl: jest.fn(async (_pjcode: string, url: string) =>
        storedDetail(url, summaryBody(`goal of ${url}`)),
      ),
      subscribe: () => () => undefined,
    } as unknown as ConsoleOfflineStore;

    const { result } = renderHook(() =>
      useConsolePrsTabSummaries(items, store, 'acme', true),
    );

    await waitFor(() => expect(Object.keys(result.current)).toHaveLength(2));
    expect(result.current['id-1']).toContain(
      'goal of https://github.com/owner/repo/issues/1',
    );
    expect(result.current['id-2']).toContain(
      'goal of https://github.com/owner/repo/issues/2',
    );
  });

  it('enqueues the images of the stored body and comments for prefetching', async () => {
    const enqueue = jest
      .spyOn(sharedConsoleImagePrefetcher, 'enqueue')
      .mockImplementation(() => undefined);
    const item = makeItem('id-1', 1);
    const detail = {
      ...storedDetail(item.url, summaryBody('goal')),
      body: 'BODY-WITH-IMAGE',
    };
    const store = {
      readItemDetailByUrl: jest.fn(async () => detail),
      subscribe: () => () => undefined,
    } as unknown as ConsoleOfflineStore;
    try {
      renderHook(() => useConsolePrsTabSummaries([item], store, 'acme', true));
      await waitFor(() => expect(enqueue).toHaveBeenCalled());
      expect(enqueue).toHaveBeenCalledWith(item.url, [
        'BODY-WITH-IMAGE',
        summaryBody('goal'),
      ]);
    } finally {
      enqueue.mockRestore();
    }
  });

  it('sets null for an item whose stored detail is missing', async () => {
    const store = {
      readItemDetailByUrl: jest.fn(async () => null),
      subscribe: () => () => undefined,
    } as unknown as ConsoleOfflineStore;

    const { result } = renderHook(() =>
      useConsolePrsTabSummaries([makeItem('id-1', 1)], store, 'acme', true),
    );

    await waitFor(() => expect(result.current).toEqual({ 'id-1': null }));
  });

  it('re-reads when the store notifies a later sync', async () => {
    let goal = 'first goal';
    const listeners = new Set<() => void>();
    const store = {
      readItemDetailByUrl: jest.fn(async (_pjcode: string, url: string) =>
        storedDetail(url, summaryBody(goal)),
      ),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as unknown as ConsoleOfflineStore;
    const items = [makeItem('id-1', 1)];

    const { result } = renderHook(() =>
      useConsolePrsTabSummaries(items, store, 'acme', true),
    );
    await waitFor(() => expect(result.current['id-1']).toContain('first goal'));

    goal = 'second goal';
    listeners.forEach((listener) => {
      listener();
    });

    await waitFor(() =>
      expect(result.current['id-1']).toContain('second goal'),
    );
  });

  it('sets null for an item whose stored read fails', async () => {
    const store = {
      readItemDetailByUrl: jest
        .fn()
        .mockRejectedValue(new Error('read failed')),
      subscribe: jest.fn(() => () => undefined),
    } as unknown as ConsoleOfflineStore;
    const items = [makeItem('PVTI_1', 1)];
    const { result } = renderHook(() =>
      useConsolePrsTabSummaries(items, store, 'acme', true),
    );
    await waitFor(() => {
      expect(result.current).toEqual({ PVTI_1: null });
    });
  });
});
