import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ConsoleApiClient } from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
import { openConsoleSyncDatabase } from '../lib/consoleSyncDatabase';
import type {
  ConsoleChangedFile,
  ConsoleComment,
  ConsoleCommit,
  ConsoleIssueState,
  ConsoleListItem,
  ConsolePullRequestStatus,
  ConsoleRelatedPullRequest,
} from '../logic/types';
import type { ConsoleCaches } from './useConsoleCaches';
import { useConsoleItemDetailData } from './useConsoleItemDetailData';

const issueItem: ConsoleListItem = {
  number: 2,
  title: 'Issue',
  url: 'https://github.com/o/r/issues/2',
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: 'PVTI_2',
  itemId: 'PVTI_2',
  isPr: false,
  relatedOpenPullRequestUrls: [],
  story: 'Story',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-10T00:00:00.000Z',
};

const createDeferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const buildCachesWithHeldStoredReads = () => {
  const commentsRead = createDeferred<ConsoleComment[] | undefined>();
  const bodyRead = createDeferred<string | undefined>();
  const client = {
    fetchItemBody: () => new Promise<string>(() => undefined),
    fetchCrossReferences: async () => [],
    fetchComments: () => new Promise<ConsoleComment[]>(() => undefined),
    fetchPrFiles: async (): Promise<ConsoleChangedFile[]> => [],
    fetchPrCommits: async (): Promise<ConsoleCommit[]> => [],
    fetchRelatedPrs: async (): Promise<ConsoleRelatedPullRequest[]> => [],
    fetchIssueState: async (): Promise<ConsoleIssueState> => ({
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: 'Issue',
      stateReason: '',
    }),
    fetchPullRequestStatus: (): Promise<ConsolePullRequestStatus> =>
      new Promise<ConsolePullRequestStatus>(() => undefined),
  } as unknown as ConsoleApiClient;
  const caches: ConsoleCaches = {
    client,
    crossReferences: new ResourceCache(async () => []),
    body: new ResourceCache(client.fetchItemBody, () => bodyRead.promise),
    comments: new ResourceCache(
      client.fetchComments,
      () => commentsRead.promise,
    ),
    files: new ResourceCache(client.fetchPrFiles),
    commits: new ResourceCache(client.fetchPrCommits),
    relatedPrs: new ResourceCache(client.fetchRelatedPrs),
    state: new ResourceCache(client.fetchIssueState),
    prStatus: new ResourceCache(client.fetchPullRequestStatus),
  };
  return { caches, commentsRead, bodyRead };
};

describe('useConsoleItemDetailData stored copy read state', () => {
  it('returns the stored detail body when every network request is rejected', async () => {
    const database = await openConsoleSyncDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('details', 'readwrite');
      transaction.objectStore('details').put({
        pjcode: 'acme-offline',
        projectItemId: issueItem.projectItemId,
        revision: 4,
        detail: {
          body: 'stored offline body',
          comments: [],
          state: {
            state: 'open',
            merged: false,
            isPullRequest: false,
            title: 'Issue',
            stateReason: '',
          },
          crossReferences: [],
        },
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();

    const rejectNetwork = async (): Promise<never> => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      throw new Error('offline');
    };
    const client = {
      fetchItemBody: rejectNetwork,
      fetchCrossReferences: rejectNetwork,
      fetchComments: rejectNetwork,
      fetchPrFiles: rejectNetwork,
      fetchPrCommits: rejectNetwork,
      fetchRelatedPrs: rejectNetwork,
      fetchIssueState: rejectNetwork,
      fetchPullRequestStatus: rejectNetwork,
    } as unknown as ConsoleApiClient;
    const caches: ConsoleCaches = {
      client,
      crossReferences: new ResourceCache(client.fetchCrossReferences),
      body: new ResourceCache(client.fetchItemBody),
      comments: new ResourceCache(client.fetchComments),
      files: new ResourceCache(client.fetchPrFiles),
      commits: new ResourceCache(client.fetchPrCommits),
      relatedPrs: new ResourceCache(client.fetchRelatedPrs),
      state: new ResourceCache(client.fetchIssueState),
      prStatus: new ResourceCache(client.fetchPullRequestStatus),
    };

    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem, 'todo-by-human', 'acme-offline'),
    );

    await waitFor(() => expect(result.current.body).toBe('stored offline body'));
    expect(result.current.bodyError).toBeNull();
  });

  it('maps the stored copy read state of the comments and of the description independently', async () => {
    const { caches, commentsRead, bodyRead } = buildCachesWithHeldStoredReads();
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem),
    );

    expect(result.current.commentsAreLoading).toBe(true);
    expect(result.current.commentsAreReadingStoredCopy).toBe(true);
    expect(result.current.bodyIsLoading).toBe(true);
    expect(result.current.bodyIsReadingStoredCopy).toBe(true);

    await act(async () => {
      commentsRead.resolve([
        {
          id: 1,
          author: 'a',
          body: 'stored comment',
          createdAt: '2026-06-10T00:00:00.000Z',
        },
      ]);
    });
    await waitFor(() =>
      expect(result.current.commentsAreReadingStoredCopy).toBe(false),
    );
    expect(result.current.commentsAreLoading).toBe(false);
    expect(result.current.bodyIsReadingStoredCopy).toBe(true);
    expect(result.current.bodyIsLoading).toBe(true);

    await act(async () => {
      bodyRead.resolve(undefined);
    });
    await waitFor(() =>
      expect(result.current.bodyIsReadingStoredCopy).toBe(false),
    );
    expect(result.current.bodyIsLoading).toBe(true);
  });

  it('reports no stored copy read for an item with in-memory comments and description', () => {
    const { caches } = buildCachesWithHeldStoredReads();
    caches.comments.seed('o/r#2', []);
    caches.body.seed('o/r#2', 'in memory body');
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem),
    );

    expect(result.current.commentsAreReadingStoredCopy).toBe(false);
    expect(result.current.bodyIsReadingStoredCopy).toBe(false);
  });
});
