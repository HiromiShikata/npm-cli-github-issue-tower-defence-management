import { renderHook } from '@testing-library/react';
import type { ConsoleApiClient } from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
import { seedConsoleItemDetailMemory } from '../lib/consoleItemDetailMemory';
import type {
  ConsoleChangedFile,
  ConsoleComment,
  ConsoleCommit,
  ConsoleCrossReference,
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
  url: 'https://github.com/example/repository/issues/2',
  repo: 'example/repository',
  nameWithOwner: 'example/repository',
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
  createdAt: '2026-12-20T00:00:00.000Z',
};

const comment: ConsoleComment = {
  id: 2,
  author: 'agent',
  body: 'prefetched comment',
  createdAt: '2026-12-20T00:00:00.000Z',
};

const pending = <T>(): Promise<T> => new Promise<T>(() => undefined);

const buildCaches = (): ConsoleCaches => {
  const client = {
    fetchItemBody: () => pending<string>(),
    fetchCrossReferences: async (): Promise<ConsoleCrossReference[]> => [],
    fetchComments: () => pending<ConsoleComment[]>(),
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
    fetchPullRequestStatus: () => pending<ConsolePullRequestStatus>(),
  } as unknown as ConsoleApiClient;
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

describe('useConsoleItemDetailData prefetched memory', () => {
  it('renders prefetched body and comments on the first render while network requests remain pending', () => {
    seedConsoleItemDetailMemory(issueItem.url, 'prefetched body', [comment]);
    const caches = buildCaches();

    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, issueItem, 'todo-by-human', 'example'),
    );

    expect(result.current.body).toBe('prefetched body');
    expect(result.current.comments).toEqual([comment]);
    expect(result.current.bodyIsLoading).toBe(false);
    expect(result.current.commentsAreLoading).toBe(false);
    expect(result.current.bodyIsReadingStoredCopy).toBe(false);
    expect(result.current.commentsAreReadingStoredCopy).toBe(false);
  });
});
