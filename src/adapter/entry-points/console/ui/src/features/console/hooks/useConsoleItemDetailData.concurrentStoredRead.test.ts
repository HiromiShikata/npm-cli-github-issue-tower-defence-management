import { renderHook, waitFor } from '@testing-library/react';
import type { ConsoleApiClient } from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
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

jest.mock('../lib/consoleDeviceStore', () => ({
  readStoredConsoleDetail: () => new Promise<never>(() => undefined),
}));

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

const comment: ConsoleComment = {
  id: 1,
  author: 'stored',
  body: 'stored comment',
  createdAt: '2026-06-10T00:00:00.000Z',
};

const createCaches = (
  fetchComments: jest.Mock,
  readComments: jest.Mock,
): ConsoleCaches => {
  const pending = (): Promise<never> => new Promise<never>(() => undefined);
  const client = {
    fetchItemBody: pending,
    fetchCrossReferences: pending,
    fetchComments,
    fetchPrFiles: pending,
    fetchPrCommits: pending,
    fetchRelatedPrs: pending,
    fetchIssueState: pending,
    fetchPullRequestStatus: pending,
  } as unknown as ConsoleApiClient;
  return {
    client,
    crossReferences: new ResourceCache<ConsoleCrossReference[]>(pending),
    body: new ResourceCache<string>(pending),
    comments: new ResourceCache<ConsoleComment[]>(
      fetchComments,
      readComments,
    ),
    files: new ResourceCache<ConsoleChangedFile[]>(pending),
    commits: new ResourceCache<ConsoleCommit[]>(pending),
    relatedPrs: new ResourceCache<ConsoleRelatedPullRequest[]>(pending),
    state: new ResourceCache<ConsoleIssueState>(pending),
    prStatus: new ResourceCache<ConsolePullRequestStatus>(pending),
  };
};

describe('useConsoleItemDetailData concurrent stored reads', () => {
  it('starts the comments refresh and shows its local copy while stored detail remains pending', async () => {
    const fetchComments = jest.fn(
      () => new Promise<ConsoleComment[]>(() => undefined),
    );
    const readComments = jest.fn(async () => [comment]);
    const caches = createCaches(fetchComments, readComments);
    const { result } = renderHook(() =>
      useConsoleItemDetailData(
        caches,
        issueItem,
        'todo-by-human',
        'acme-offline',
      ),
    );

    await waitFor(() => {
      expect(fetchComments).toHaveBeenCalledTimes(1);
      expect(readComments).toHaveBeenCalledTimes(1);
      expect(result.current.comments).toEqual([comment]);
    });
  });
});
