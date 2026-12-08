import { act, renderHook } from '@testing-library/react';
import { ResourceCache } from '../lib/resourceCache';
import type {
  ConsoleChangedFile,
  ConsoleComment,
  ConsoleCrossReference,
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
  relatedOpenPullRequestUrls: ['https://github.com/o/r/pull/9'],
  story: 'Story',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-10T00:00:00.000Z',
};

const prItem: ConsoleListItem = {
  ...issueItem,
  number: 1,
  url: 'https://github.com/o/r/pull/1',
  isPr: true,
  relatedOpenPullRequestUrls: [],
};

const relatedPullRequest: ConsoleRelatedPullRequest = {
  url: 'https://github.com/o/r/pull/9',
  branchName: 'feat',
  createdAt: '2026-06-10T00:00:00.000Z',
  isDraft: false,
  isConflicted: false,
  mergeableStatus: 'MERGEABLE',
  isPassedAllCiJob: true,
  isCiStateSuccess: true,
  isResolvedAllReviewComments: true,
  isBranchOutOfDate: false,
  missingRequiredCheckNames: [],
  ciStatusAvailability: 'AVAILABLE',
  summary: {
    title: 'Linked PR',
    body: 'body',
    additions: 5,
    deletions: 1,
    changedFiles: 2,
  },
};

const changedFile = (path: string): ConsoleChangedFile => ({
  path,
  additions: 1,
  deletions: 0,
  status: 'added',
  patch: null,
  rawUrl: null,
});

const commit = (message: string): ConsoleCommit => ({
  sha: 'abc',
  message,
  author: 'a',
  authoredAt: '2026-06-10T00:00:00.000Z',
});

type ServerState = { isConfirmed: boolean };

const savedThenConfirmed = <T>(
  server: ServerState,
  savedCopy: T,
  confirmed: T,
): ResourceCache<T> => {
  let isServedFromLocalCopy = false;
  return new ResourceCache<T>(
    async () => {
      isServedFromLocalCopy = !server.isConfirmed;
      return server.isConfirmed ? confirmed : savedCopy;
    },
    undefined,
    () => isServedFromLocalCopy,
  );
};

const buildCaches = (server: ServerState): ConsoleCaches => {
  const state: ConsoleIssueState = {
    state: 'open',
    merged: false,
    isPullRequest: true,
    title: 'title',
    stateReason: '',
  };
  const prStatus: ConsolePullRequestStatus = {
    found: true,
    isConflicted: false,
    mergeableStatus: 'MERGEABLE',
    isPassedAllCiJob: true,
    isCiStateSuccess: true,
    isBranchOutOfDate: false,
    missingRequiredCheckNames: [],
  };
  const noClient = {} as ConsoleCaches['client'];
  return {
    client: noClient,
    body: savedThenConfirmed(server, 'saved body', 'server body'),
    comments: savedThenConfirmed<ConsoleComment[]>(server, [], []),
    crossReferences: new ResourceCache<ConsoleCrossReference[]>(async () => []),
    files: savedThenConfirmed(
      server,
      [changedFile('saved.ts')],
      [changedFile('server.ts')],
    ),
    commits: savedThenConfirmed(
      server,
      [commit('saved commit')],
      [commit('server commit')],
    ),
    relatedPrs: new ResourceCache<ConsoleRelatedPullRequest[]>(async () => [
      relatedPullRequest,
    ]),
    state: savedThenConfirmed(server, state, state),
    prStatus: savedThenConfirmed(server, prStatus, prStatus),
  };
};

const flushAsync = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(milliseconds);
  });
};

describe('useConsoleItemDetailData while saved copies are shown', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('replaces every saved section of a pull request with the server response and clears its unconfirmed notices', async () => {
    const server: ServerState = { isConfirmed: false };
    const caches = buildCaches(server);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, prItem),
    );
    await flushAsync(0);
    expect(result.current.body).toBe('saved body');
    expect([...result.current.unconfirmedSections].sort()).toEqual(
      [
        'commits',
        'comments',
        'description',
        'item state',
        'pull request status',
        'changed files',
      ].sort(),
    );

    server.isConfirmed = true;
    await flushAsync(1000);

    expect(result.current.body).toBe('server body');
    expect(result.current.files[0].path).toBe('server.ts');
    expect(result.current.commits[0].message).toBe('server commit');
    expect(result.current.unconfirmedSections).toEqual([]);
  });

  it('replaces the saved changed files and commits of a related pull request with the server response', async () => {
    const server: ServerState = { isConfirmed: false };
    const caches = buildCaches(server);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem),
    );
    await flushAsync(0);
    const savedView = result.current.relatedPullRequests[0];
    expect(savedView.files[0].path).toBe('saved.ts');
    expect(savedView.filesAreUnconfirmed).toBe(true);
    expect(savedView.commitsAreUnconfirmed).toBe(true);

    server.isConfirmed = true;
    await flushAsync(1000);

    const confirmedView = result.current.relatedPullRequests[0];
    expect(confirmedView.files[0].path).toBe('server.ts');
    expect(confirmedView.commits[0].message).toBe('server commit');
    expect(confirmedView.filesAreUnconfirmed).toBe(false);
    expect(confirmedView.commitsAreUnconfirmed).toBe(false);
  });

  it('requests the related pull request again when the window comes online', async () => {
    const server: ServerState = { isConfirmed: false };
    const caches = buildCaches(server);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem),
    );
    await flushAsync(0);
    server.isConfirmed = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(result.current.relatedPullRequests[0].filesAreUnconfirmed).toBe(
      false,
    );
    expect(result.current.relatedPullRequests[0].commitsAreUnconfirmed).toBe(
      false,
    );
  });

  it('does not restart the related pull request loads when an unconfirmed related pull request list is requested again with the same content', async () => {
    const filesFetcher = jest.fn(async () => [changedFile('server.ts')]);
    const commitsFetcher = jest.fn(async () => [commit('server commit')]);
    let isRelatedServedFromLocalCopy = false;
    let relatedIsConfirmed = false;
    const relatedFetcher = jest.fn(async () => {
      isRelatedServedFromLocalCopy = !relatedIsConfirmed;
      return [{ ...relatedPullRequest }];
    });
    const caches: ConsoleCaches = {
      ...buildCaches({ isConfirmed: true }),
      files: new ResourceCache<ConsoleChangedFile[]>(filesFetcher),
      commits: new ResourceCache<ConsoleCommit[]>(commitsFetcher),
      relatedPrs: new ResourceCache<ConsoleRelatedPullRequest[]>(
        relatedFetcher,
        undefined,
        () => isRelatedServedFromLocalCopy,
      ),
    };
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem),
    );
    await flushAsync(0);
    expect(relatedFetcher).toHaveBeenCalledTimes(1);
    expect(filesFetcher).toHaveBeenCalledTimes(1);
    expect(commitsFetcher).toHaveBeenCalledTimes(1);

    await flushAsync(1000);
    expect(relatedFetcher).toHaveBeenCalledTimes(2);
    await flushAsync(2000);
    expect(relatedFetcher).toHaveBeenCalledTimes(3);

    expect(filesFetcher).toHaveBeenCalledTimes(1);
    expect(commitsFetcher).toHaveBeenCalledTimes(1);
    expect(result.current.relatedPullRequests[0].filesAreLoading).toBe(false);
    expect(result.current.relatedPullRequests[0].files[0].path).toBe(
      'server.ts',
    );

    relatedIsConfirmed = true;
    await flushAsync(4000);
    expect(relatedFetcher).toHaveBeenCalledTimes(4);
    expect(filesFetcher).toHaveBeenCalledTimes(1);
  });
});
