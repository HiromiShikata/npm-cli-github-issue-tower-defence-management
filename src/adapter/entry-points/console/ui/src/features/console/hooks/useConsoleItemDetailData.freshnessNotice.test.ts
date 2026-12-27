import { renderHook } from '@testing-library/react';
import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleComment, ConsoleListItem } from '../logic/types';
import type { ConsoleCaches } from './useConsoleCaches';
import { useConsoleItemDetailData } from './useConsoleItemDetailData';

const item: ConsoleListItem = {
  number: 7,
  title: 'Task',
  url: 'https://github.com/o/r/issues/7',
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: 'PVTI_7',
  itemId: 'PVTI_7',
  isPr: false,
  story: 'Story',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-10T00:00:00.000Z',
  relatedOpenPullRequestUrls: [],
};

const pending = <T,>(): Promise<T> => new Promise<T>(() => {});

const buildCaches = (): ConsoleCaches => {
  const client = {
    fetchItemBody: async () => pending<string>(),
    fetchCrossReferences: async () => pending<never[]>(),
    fetchComments: async () => pending<ConsoleComment[]>(),
    fetchPrFiles: async () => pending<never[]>(),
    fetchPrCommits: async () => pending<never[]>(),
    fetchRelatedPrs: async () => pending<never[]>(),
    fetchIssueState: async () => pending<never>(),
    fetchPullRequestStatus: async () => pending<never>(),
  };
  const caches: ConsoleCaches = {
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
  const key = `${item.repo}#${item.number}`;
  caches.body.seed(key, 'stored body');
  caches.comments.seed(key, []);
  return caches;
};

describe('useConsoleItemDetailData freshness notices', () => {
  it('marks stored body and comments as unconfirmed while their background refresh is pending', () => {
    const caches = buildCaches();
    const { result } = renderHook(() =>
      useConsoleItemDetailData(caches, item, 'todo-by-human', 'acme'),
    );

    expect(result.current.body).toBe('stored body');
    expect(result.current.comments).toEqual([]);
    expect(result.current.unconfirmedSections).toEqual(
      expect.arrayContaining(['body', 'comments']),
    );
  });
});
