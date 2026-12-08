import { act, renderHook } from '@testing-library/react';
import {
  ConsoleServerError,
  ConsoleUpstreamUnavailableError,
} from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
import type {
  ConsoleChangedFile,
  ConsoleCommit,
  ConsoleListItem,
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

type Behaviour =
  'confirmed' | 'server error' | 'upstream unavailable' | 'client error';

const buildCaches = (behaviourOf: () => Behaviour): ConsoleCaches => {
  const respond = <T>(confirmed: T): T => {
    const behaviour = behaviourOf();
    if (behaviour === 'server error') {
      throw new ConsoleServerError('HTTP 500', 500);
    }
    if (behaviour === 'upstream unavailable') {
      throw new ConsoleUpstreamUnavailableError('HTTP 503', 503);
    }
    if (behaviour === 'client error') {
      throw new Error('HTTP 404');
    }
    return confirmed;
  };
  return {
    client: {} as ConsoleCaches['client'],
    body: new ResourceCache<string>(async () => 'body'),
    comments: new ResourceCache(async () => []),
    crossReferences: new ResourceCache(async () => []),
    files: new ResourceCache<ConsoleChangedFile[]>(async () =>
      respond([changedFile('server.ts')]),
    ),
    commits: new ResourceCache<ConsoleCommit[]>(async () =>
      respond([commit('server commit')]),
    ),
    relatedPrs: new ResourceCache<ConsoleRelatedPullRequest[]>(async () => [
      relatedPullRequest,
    ]),
    state: new ResourceCache(async () => {
      throw new Error('unused');
    }),
    prStatus: new ResourceCache(async () => {
      throw new Error('unused');
    }),
  };
};

const flushAsync = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(milliseconds);
  });
};

describe('useConsoleItemDetailData when a related pull request read fails on the server', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const primeThenFail = async (behaviour: {
    current: Behaviour;
  }): Promise<ConsoleCaches> => {
    const caches = buildCaches(() => behaviour.current);
    await caches.files.refresh(relatedPullRequest.url, relatedPullRequest.url);
    await caches.commits.refresh(
      relatedPullRequest.url,
      relatedPullRequest.url,
    );
    behaviour.current = 'server error';
    return caches;
  };

  it('keeps requesting the saved files and commits and removes the notices once the server answers', async () => {
    const behaviour = { current: 'confirmed' as Behaviour };
    const caches = await primeThenFail(behaviour);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem),
    );
    await flushAsync(0);
    const failedView = result.current.relatedPullRequests[0];
    expect(failedView.filesAreUnconfirmed).toBe(true);
    expect(failedView.commitsAreUnconfirmed).toBe(true);

    behaviour.current = 'confirmed';
    await flushAsync(1000);

    const confirmedView = result.current.relatedPullRequests[0];
    expect(confirmedView.filesAreUnconfirmed).toBe(false);
    expect(confirmedView.commitsAreUnconfirmed).toBe(false);
    expect(confirmedView.files[0].path).toBe('server.ts');
  });

  it('keeps requesting the files and commits when the upstream is unavailable and no stored copy exists', async () => {
    const behaviour = { current: 'confirmed' as Behaviour };
    const caches = await primeThenFail(behaviour);
    behaviour.current = 'upstream unavailable';
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem),
    );
    await flushAsync(0);
    expect(result.current.relatedPullRequests[0].filesAreUnconfirmed).toBe(
      true,
    );

    behaviour.current = 'confirmed';
    await flushAsync(1000);
    expect(result.current.relatedPullRequests[0].filesAreUnconfirmed).toBe(
      false,
    );
    expect(result.current.relatedPullRequests[0].commitsAreUnconfirmed).toBe(
      false,
    );
  });

  it('does not request again after a client error', async () => {
    const behaviour = { current: 'confirmed' as Behaviour };
    const caches = await primeThenFail(behaviour);
    behaviour.current = 'client error';
    const refreshSpy = jest.spyOn(caches.files, 'refresh');
    renderHook(() => useConsoleItemDetailData(caches, issueItem));
    await flushAsync(0);
    await flushAsync(120000);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });
});
