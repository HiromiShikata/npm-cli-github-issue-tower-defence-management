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

type ItemKind = 'issue' | 'pull request';

type TestCase = {
  kind: ItemKind;
  isPr: boolean;
  url: string;
};

const testCases: TestCase[] = [
  {
    kind: 'issue',
    isPr: false,
    url: 'https://github.com/acme/repo/issues/1',
  },
  {
    kind: 'pull request',
    isPr: true,
    url: 'https://github.com/acme/repo/pull/2',
  },
];

const createItem = (
  testCase: TestCase,
  updatedAt: string,
): ConsoleListItem => ({
  number: testCase.isPr ? 2 : 1,
  title: testCase.kind,
  url: testCase.url,
  repo: 'acme/repo',
  nameWithOwner: 'acme/repo',
  projectItemId: `PVTI_${testCase.isPr ? 2 : 1}`,
  itemId: `PVTI_${testCase.isPr ? 2 : 1}`,
  isPr: testCase.isPr,
  story: 'Story',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-12-27T00:00:00.000Z',
  updatedAt,
  relatedOpenPullRequestUrls: [],
});

const createCaches = (
  fetchItemBody: jest.Mock,
  fetchComments: jest.Mock,
): ConsoleCaches => {
  const client = {
    fetchItemBody,
    fetchCrossReferences: async (): Promise<ConsoleCrossReference[]> => [],
    fetchComments,
    fetchPrFiles: async (): Promise<ConsoleChangedFile[]> => [],
    fetchPrCommits: async (): Promise<ConsoleCommit[]> => [],
    fetchRelatedPrs: async (): Promise<ConsoleRelatedPullRequest[]> => [],
    fetchIssueState: async (): Promise<ConsoleIssueState> => ({
      state: 'open',
      merged: false,
      isPullRequest: false,
      title: 'Task',
      stateReason: '',
    }),
    fetchPullRequestStatus: async (): Promise<ConsolePullRequestStatus> => ({
      found: false,
      isConflicted: false,
      mergeableStatus: 'UNKNOWN',
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
    }),
  } as unknown as ConsoleApiClient;
  return {
    client,
    body: new ResourceCache<string>(fetchItemBody),
    comments: new ResourceCache<ConsoleComment[]>(fetchComments),
    crossReferences: new ResourceCache<ConsoleCrossReference[]>(
      client.fetchCrossReferences,
    ),
    files: new ResourceCache<ConsoleChangedFile[]>(client.fetchPrFiles),
    commits: new ResourceCache<ConsoleCommit[]>(client.fetchPrCommits),
    relatedPrs: new ResourceCache<ConsoleRelatedPullRequest[]>(
      client.fetchRelatedPrs,
    ),
    state: new ResourceCache<ConsoleIssueState>(client.fetchIssueState),
    prStatus: new ResourceCache<ConsolePullRequestStatus>(
      client.fetchPullRequestStatus,
    ),
  };
};

const comment = (body: string): ConsoleComment => ({
  id: body.length,
  author: 'author',
  body,
  createdAt: '2026-12-27T00:00:00.000Z',
});

describe('useConsoleItemDetailData updated item refresh', () => {
  it.each(testCases)(
    'refetches the open $kind body and comments only when updatedAt changes',
    async (testCase) => {
      let bodyRequestCount = 0;
      let commentRequestCount = 0;
      const fetchItemBody = jest.fn(async (): Promise<string> => {
        bodyRequestCount += 1;
        return `body ${bodyRequestCount}`;
      });
      const fetchComments = jest.fn(async (): Promise<ConsoleComment[]> => {
        commentRequestCount += 1;
        return [comment(`comment ${commentRequestCount}`)];
      });
      const caches = createCaches(fetchItemBody, fetchComments);
      const initialItem = createItem(testCase, '2026-12-27T00:00:00.000Z');
      const { result, rerender } = renderHook(
        ({ selectedItem }: { selectedItem: ConsoleListItem }) =>
          useConsoleItemDetailData(caches, selectedItem),
        { initialProps: { selectedItem: initialItem } },
      );

      await waitFor(() => {
        expect(result.current.body).toBe('body 1');
        expect(result.current.comments[0]?.body).toBe('comment 1');
      });
      expect(fetchItemBody).toHaveBeenCalledTimes(1);
      expect(fetchComments).toHaveBeenCalledTimes(1);

      rerender({
        selectedItem: createItem(testCase, '2026-12-27T00:01:00.000Z'),
      });

      await waitFor(() => {
        expect(result.current.body).toBe('body 2');
        expect(result.current.comments[0]?.body).toBe('comment 2');
      });
      expect(fetchItemBody).toHaveBeenCalledTimes(2);
      expect(fetchComments).toHaveBeenCalledTimes(2);

      rerender({
        selectedItem: createItem(testCase, '2026-12-27T00:01:00.000Z'),
      });
      await waitFor(() => expect(result.current.body).toBe('body 2'));
      expect(fetchItemBody).toHaveBeenCalledTimes(2);
      expect(fetchComments).toHaveBeenCalledTimes(2);
    },
  );
});
