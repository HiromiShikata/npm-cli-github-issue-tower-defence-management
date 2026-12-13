import 'fake-indexeddb/auto';

import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from '@testing-library/react';
import React from 'react';
import { ConsoleAttachmentTransientFailureError } from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ResourceCache } from '../lib/resourceCache';
import { ConsoleItemDetailContainer } from '../pages/ConsoleItemDetailContainer';
import {
  consoleChangedFilesFixture,
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
  consoleStoryColorsFixture,
} from '../testing/fixtures';
import {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import { useConsoleActionQueue } from './useConsoleActionQueue';
import type { ConsoleCaches } from './useConsoleCaches';
import type { ConsoleOperationsApi } from './useConsoleOperations';

const item = consoleListItemsFixture[2];
const retryNotBeforeEpochMs = Date.UTC(2026, 11, 13, 17, 0, 0);
const transientFailure = (rateLimited: boolean) =>
  new ConsoleAttachmentTransientFailureError('attachment upload was limited', {
    rateLimited,
    retryNotBeforeEpochMs: rateLimited ? retryNotBeforeEpochMs : null,
  });

const cachesForTest = (): ConsoleCaches => {
  const client = {
    fetchItemBody: async () => '# body',
    fetchCrossReferences: async () => [],
    fetchComments: async () => [],
    fetchPrFiles: async () => consoleChangedFilesFixture,
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () => [],
    fetchIssueState: async () => ({
      state: 'open' as const,
      merged: false,
      isPullRequest: false,
      title: item.title,
      stateReason: '',
    }),
    fetchPullRequestStatus: async () => ({
      found: true,
      isConflicted: false,
      mergeableStatus: 'MERGEABLE' as const,
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
    }),
  };
  return {
    client,
    body: new ResourceCache(client.fetchItemBody),
    comments: new ResourceCache(client.fetchComments),
    crossReferences: new ResourceCache(client.fetchCrossReferences),
    files: new ResourceCache(client.fetchPrFiles),
    commits: new ResourceCache(client.fetchPrCommits),
    relatedPrs: new ResourceCache(client.fetchRelatedPrs),
    state: new ResourceCache(client.fetchIssueState),
    prStatus: new ResourceCache(client.fetchPullRequestStatus),
  };
};

const operationsFor = (
  addComment: ConsoleOperationsApi['addComment'],
): ConsoleOperationsApi =>
  new Proxy({ addComment } as ConsoleOperationsApi, {
    get(target, property) {
      return property in target
        ? target[property as keyof ConsoleOperationsApi]
        : jest.fn();
    },
  });

const renderDirectComment = (
  operations: ConsoleOperationsApi,
): ReturnType<typeof render> =>
  render(
    React.createElement(ConsoleItemDetailContainer, {
      tab: 'todo-by-human',
      item,
      caches: cachesForTest(),
      operations,
      pjcode: 'acme',
      statusOptions: consoleStatusOptionsFixture,
      storyOptions: [],
      agentOptions: [],
      storyColors: consoleStoryColorsFixture,
      storyName: 'TDPM Console port',
      overlayStatus: null,
      now: retryNotBeforeEpochMs - 60_000,
      onQueueAction: jest.fn(),
    }),
  );

const settle = async (): Promise<void> => {
  await act(async () => {
    await whenPersistedWritesSettled();
    await Promise.resolve();
  });
};

describe('direct comment rate-limit persistence', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(retryNotBeforeEpochMs - 60_000);
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
  });

  afterEach(async () => {
    await settle();
    setPersistedConsoleActionsForStory([]);
    jest.useRealTimers();
    localStorage.clear();
  });

  it('pins a non-rate-limited transient direct comment failure as failedReason-only', async () => {
    const addComment = jest.fn(async () => {
      throw transientFailure(false);
    });
    const view = renderDirectComment(operationsFor(addComment));
    const input = view.getByPlaceholderText('Leave a comment…');
    await act(async () => {
      fireEvent.change(input, { target: { value: 'plain comment' } });
      fireEvent.click(view.getByText('Comment'));
    });
    await waitFor(() => expect(addComment).toHaveBeenCalledTimes(1));
    await settle();

    const stored = await durableSubmitQueueStore.listActions();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      failedReason: 'attachment upload was limited',
    });
    expect(stored[0]).not.toHaveProperty('rateLimited');
    expect(stored[0]).not.toHaveProperty('retryNotBeforeEpochMs');
  });

  it('persists the direct comment rate limit and does not retry the comment before the stored time', async () => {
    const addComment = jest.fn(async () => {
      throw transientFailure(true);
    });
    const view = renderDirectComment(operationsFor(addComment));
    const input = view.getByPlaceholderText('Leave a comment…');
    await act(async () => {
      fireEvent.change(input, { target: { value: 'comment with attachment' } });
      fireEvent.click(view.getByText('Comment'));
    });
    await waitFor(() => expect(addComment).toHaveBeenCalledTimes(1));
    await settle();

    const stored = await durableSubmitQueueStore.listActions();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      rateLimited: true,
      retryNotBeforeEpochMs,
      failedReason: 'attachment upload was limited',
    });
    expect(stored[0]).not.toHaveProperty('failedReasonOnly');

    const fetchMock = jest.fn<
      Promise<Response>,
      [RequestInfo | URL, RequestInit?]
    >(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ ok: true }),
        }) as Response,
    );
    const originalFetch = global.fetch;
    global.fetch = fetchMock;
    try {
      renderHook(() => useConsoleActionQueue());
      await settle();
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await settle();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('records a future backoff time when a rate-limited direct comment reports no retry time', async () => {
    const addComment = jest.fn(async () => {
      throw new ConsoleAttachmentTransientFailureError(
        'attachment upload was limited',
        { rateLimited: true, retryNotBeforeEpochMs: null },
      );
    });
    const view = renderDirectComment(operationsFor(addComment));
    const input = view.getByPlaceholderText('Leave a comment…');
    await act(async () => {
      fireEvent.change(input, {
        target: { value: 'comment without retry time' },
      });
      fireEvent.click(view.getByText('Comment'));
    });
    await waitFor(() => expect(addComment).toHaveBeenCalledTimes(1));
    await settle();

    const stored = await durableSubmitQueueStore.listActions();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      rateLimited: true,
      failedReason: 'attachment upload was limited',
    });
    expect(stored[0].retryNotBeforeEpochMs).toBeGreaterThan(Date.now());

    const fetchMock = jest.fn<
      Promise<Response>,
      [RequestInfo | URL, RequestInit?]
    >(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ ok: true }),
        }) as Response,
    );
    const originalFetch = global.fetch;
    global.fetch = fetchMock;
    try {
      renderHook(() => useConsoleActionQueue());
      await settle();
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      await settle();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });
});
