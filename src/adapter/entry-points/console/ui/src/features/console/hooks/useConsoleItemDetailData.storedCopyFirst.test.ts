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
  number: 3,
  title: 'Pull request',
  url: 'https://github.com/o/r/pull/3',
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: 'PVTI_3',
  itemId: 'PVTI_3',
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

const neverSettles = () => new Promise<never>(() => undefined);

const buildCachesWithoutNetwork = (): ConsoleCaches => {
  const client = {
    fetchItemBody: neverSettles,
    fetchComments: neverSettles,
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

describe('useConsoleItemDetailData shows the stored copy without waiting for the network', () => {
  it('shows the stored pull request files when the body and comments are already in memory', async () => {
    const storedFile = {
      path: 'src/stored.ts',
      additions: 1,
      deletions: 0,
      status: 'modified',
      patch: null,
      rawUrl: null,
    };
    await writeConsoleDetails('acme-stored-first', [
      {
        projectItemId: pullRequestItem.projectItemId,
        revision: 1,
        detail: {
          payloads: {
            [consoleStoredPayloadKey('/api/prfiles', pullRequestItem.url)]: {
              files: [storedFile],
            },
          },
        },
      },
    ]);
    const caches = buildCachesWithoutNetwork();
    const key = `${pullRequestItem.repo}#${pullRequestItem.number}`;
    caches.body.seed(key, 'in memory body');
    caches.comments.seed(key, []);

    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        pullRequestItem,
        'todo-by-human',
        'acme-stored-first',
      ),
    );

    await waitFor(() => expect(result.current.files).toEqual([storedFile]));
    expect(result.current.filesAreLoading).toBe(false);
  });
});
