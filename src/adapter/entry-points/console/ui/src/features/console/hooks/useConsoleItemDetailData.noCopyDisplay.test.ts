import 'fake-indexeddb/auto';
import { renderHook, waitFor } from '@testing-library/react';
import type { ConsoleApiClient } from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleListItem } from '../logic/types';
import type { ConsoleCaches } from './useConsoleCaches';
import { useConsoleItemDetailData } from './useConsoleItemDetailData';

const issueItem: ConsoleListItem = {
  number: 5,
  title: 'Issue without a local copy',
  url: 'https://github.com/o/r/issues/5',
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: 'PVTI_5',
  itemId: 'PVTI_5',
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

const neverSettles = () => new Promise<never>(() => undefined);

const buildCaches = (
  network: (name: 'body' | 'comments') => Promise<unknown>,
): ConsoleCaches => {
  const client = {
    fetchItemBody: () => network('body'),
    fetchComments: () => network('comments'),
    fetchCrossReferences: neverSettles,
    fetchPrFiles: neverSettles,
    fetchPrCommits: neverSettles,
    fetchRelatedPrs: neverSettles,
    fetchIssueState: neverSettles,
    fetchPullRequestStatus: neverSettles,
  } as unknown as ConsoleApiClient;
  return {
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
};

describe('useConsoleItemDetailData without a local copy', () => {
  it.each([
    {
      name: 'shows the loading state while the network stalls',
      network: neverSettles,
      expected: {
        commentsAreLoading: true,
        commentsError: null,
        bodyIsLoading: true,
        bodyError: null,
      },
    },
    {
      name: 'shows the failed read when the server rejects the body and comments',
      network: (name: 'body' | 'comments') =>
        Promise.reject(new Error(`fixture failure for ${name}`)),
      expected: {
        commentsAreLoading: false,
        commentsError: 'fixture failure for comments',
        bodyIsLoading: false,
        bodyError: 'fixture failure for body',
      },
    },
  ])('$name', async ({ network, expected }) => {
    const caches = buildCaches(network);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        issueItem,
        'todo-by-human',
        'acme-no-copy',
      ),
    );

    await waitFor(() =>
      expect(result.current.commentsAreReadingStoredCopy).toBe(false),
    );
    await waitFor(() => {
      expect(result.current.commentsAreLoading).toBe(
        expected.commentsAreLoading,
      );
      expect(result.current.commentsError).toBe(expected.commentsError);
      expect(result.current.bodyIsLoading).toBe(expected.bodyIsLoading);
      expect(result.current.bodyError).toBe(expected.bodyError);
    });
  });
});
