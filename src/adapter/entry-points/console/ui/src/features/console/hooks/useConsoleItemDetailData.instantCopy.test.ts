import { act, renderHook, waitFor } from '@testing-library/react';
import type { ConsoleApiClient } from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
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

const key = 'o/r#2';

const comment = (body: string): ConsoleComment => ({
  id: body.length,
  author: 'a',
  body,
  createdAt: '2026-06-10T00:00:00.000Z',
});

const buildCaches = (options: {
  fetchComments: () => Promise<ConsoleComment[]>;
  fetchItemBody: () => Promise<string>;
  readLocalComments?: () => Promise<ConsoleComment[] | undefined>;
  readLocalBody?: () => Promise<string | undefined>;
}): ConsoleCaches => {
  const pending = <T>() => new Promise<T>(() => undefined);
  const client = {
    fetchItemBody: options.fetchItemBody,
    fetchCrossReferences: async () => [],
    fetchComments: options.fetchComments,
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
    fetchPullRequestStatus: async (): Promise<ConsolePullRequestStatus> =>
      pending<ConsolePullRequestStatus>(),
  } as unknown as ConsoleApiClient;
  return {
    client,
    body: new ResourceCache(client.fetchItemBody, options.readLocalBody),
    comments: new ResourceCache(
      client.fetchComments,
      options.readLocalComments,
    ),
    crossReferences: new ResourceCache(client.fetchCrossReferences),
    files: new ResourceCache(client.fetchPrFiles),
    commits: new ResourceCache(client.fetchPrCommits),
    relatedPrs: new ResourceCache(client.fetchRelatedPrs),
    state: new ResourceCache(client.fetchIssueState),
    prStatus: new ResourceCache(client.fetchPullRequestStatus),
  };
};

describe('useConsoleItemDetailData instant copy display', () => {
  it('shows the in-memory comments and body without a loading state while the network requests are pending', async () => {
    const caches = buildCaches({
      fetchComments: () => new Promise<ConsoleComment[]>(() => undefined),
      fetchItemBody: () => new Promise<string>(() => undefined),
    });
    caches.comments.seed(key, [comment('already prefetched')]);
    caches.body.seed(key, 'prefetched body');
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem),
    );

    expect(result.current.commentsAreLoading).toBe(false);
    expect(result.current.comments.map((entry) => entry.body)).toEqual([
      'already prefetched',
    ]);
    expect(result.current.bodyIsLoading).toBe(false);
    expect(result.current.body).toBe('prefetched body');
  });

  it('shows the stored comments and body without a loading state while the network requests are pending', async () => {
    const caches = buildCaches({
      fetchComments: () => new Promise<ConsoleComment[]>(() => undefined),
      fetchItemBody: () => new Promise<string>(() => undefined),
      readLocalComments: async () => [comment('stored comment')],
      readLocalBody: async () => 'stored body',
    });
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem),
    );

    await waitFor(() =>
      expect(result.current.comments.map((entry) => entry.body)).toEqual([
        'stored comment',
      ]),
    );
    expect(result.current.commentsAreLoading).toBe(false);
    await waitFor(() => expect(result.current.body).toBe('stored body'));
    expect(result.current.bodyIsLoading).toBe(false);
  });

  it('updates the comments in place when the background refresh returns different comments', async () => {
    const resolvers: Array<(value: ConsoleComment[]) => void> = [];
    const caches = buildCaches({
      fetchComments: () =>
        new Promise<ConsoleComment[]>((resolve) => {
          resolvers.push(resolve);
        }),
      fetchItemBody: async () => 'body',
    });
    caches.comments.seed(key, [comment('old')]);
    const commentsAreLoadingByRender: boolean[] = [];
    const { result } = renderHook(() => {
      const data = useConsoleItemDetailData(caches, issueItem);
      commentsAreLoadingByRender.push(data.commentsAreLoading);
      return data;
    });

    await waitFor(() => expect(resolvers.length).toBeGreaterThan(0));
    act(() => resolvers[0]([comment('old'), comment('new')]));
    await waitFor(() =>
      expect(result.current.comments.map((entry) => entry.body)).toEqual([
        'old',
        'new',
      ]),
    );
    expect(commentsAreLoadingByRender.every((loading) => !loading)).toBe(true);
  });

  it('reports the comments as loading only when no copy exists anywhere', async () => {
    const caches = buildCaches({
      fetchComments: () => new Promise<ConsoleComment[]>(() => undefined),
      fetchItemBody: () => new Promise<string>(() => undefined),
      readLocalComments: async () => undefined,
    });
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem),
    );

    expect(result.current.commentsAreLoading).toBe(true);
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.commentsAreLoading).toBe(true);
  });
});
