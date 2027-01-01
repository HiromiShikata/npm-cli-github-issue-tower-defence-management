import 'fake-indexeddb/auto';
import { renderHook, waitFor } from '@testing-library/react';
import type { ConsoleApiClient } from '../lib/consoleApi';
import { writeConsoleDetails } from '../lib/consoleDeviceStore';
import { consoleStoredPayloadKey } from '../lib/consoleStoredItemDetail';
import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleListItem } from '../logic/types';
import type { ConsoleCaches } from './useConsoleCaches';
import { useConsoleItemDetailData } from './useConsoleItemDetailData';

const pullRequestItem: ConsoleListItem = {
  number: 867,
  title: 'Pull request stored offline',
  url: 'https://github.com/o/r/pull/867',
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: 'PVTI_867',
  itemId: 'PVTI_867',
  isPr: true,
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

const storedFile = {
  path: 'src/stored.ts',
  additions: 1,
  deletions: 0,
  status: 'modified',
  patch: null,
  rawUrl: null,
};

const rejectOffline = (): Promise<never> =>
  Promise.reject(new Error('offline'));

const buildCachesWithRejectedNetwork = (): ConsoleCaches => {
  const client = {
    fetchItemBody: rejectOffline,
    fetchComments: rejectOffline,
    fetchCrossReferences: rejectOffline,
    fetchPrFiles: rejectOffline,
    fetchPrCommits: rejectOffline,
    fetchRelatedPrs: rejectOffline,
    fetchIssueState: rejectOffline,
    fetchPullRequestStatus: rejectOffline,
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

describe('useConsoleItemDetailData offline with stored payloads', () => {
  it('shows the stored description and changed files when the network is rejected', async () => {
    await writeConsoleDetails('acme-offline-payloads', [
      {
        projectItemId: pullRequestItem.projectItemId,
        revision: 7,
        detail: {
          payloads: {
            [consoleStoredPayloadKey('/api/itembody', pullRequestItem.url)]: {
              body: 'Stored description body',
            },
            [consoleStoredPayloadKey('/api/comments', pullRequestItem.url)]: [],
            [consoleStoredPayloadKey('/api/prfiles', pullRequestItem.url)]: {
              files: [storedFile],
            },
          },
        },
      },
    ]);
    const caches = buildCachesWithRejectedNetwork();

    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        pullRequestItem,
        'todo-by-human',
        'acme-offline-payloads',
      ),
    );

    await waitFor(() =>
      expect(result.current.body).toBe('Stored description body'),
    );
    await waitFor(() => expect(result.current.files).toEqual([storedFile]));
    expect(result.current.bodyError).toBeNull();
    expect(result.current.filesError).toBeNull();
    expect(result.current.filesAreLoading).toBe(false);
  });
});
