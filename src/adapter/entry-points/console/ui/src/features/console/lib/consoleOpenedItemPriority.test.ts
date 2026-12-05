import { act, renderHook, waitFor } from '@testing-library/react';
import { useConsolePrsTabSummaries } from '../hooks/useConsolePrsTabSummaries';
import { useConsoleResource } from '../hooks/useConsoleResource';
import type { ConsoleComment, ConsoleListItem } from '../logic/types';
import type { ConsoleApiClient } from './consoleApi';
import { createImagePrefetcher } from './consoleImagePrefetch';
import { createItemDetailPrefetcher } from './consoleItemDetailPrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import { ResourceCache } from './resourceCache';

const makeItem = (index: number): ConsoleListItem => ({
  number: index + 1,
  title: `Issue ${index + 1}`,
  url: `https://github.com/example/repository/issues/${index + 1}`,
  repo: 'example/repository',
  nameWithOwner: 'example/repository',
  projectItemId: `item-${index + 1}`,
  itemId: `item-${index + 1}`,
  isPr: false,
  story: '',
  status: 'Todo',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-08-31T00:00:00.000Z',
  relatedOpenPullRequestUrls: [],
});

type PendingRequest = {
  path: string;
  resolve: () => void;
};

const createTransport = () => {
  const pending: PendingRequest[] = [];
  const started: string[] = [];
  const queued: Array<{
    path: string;
    resolve: () => void;
  }> = [];
  let active = 0;
  const admit = (): void => {
    while (active < 6 && queued.length > 0) {
      const request = queued.shift();
      if (request === undefined) return;
      active += 1;
      started.push(request.path);
      pending.push({
        path: request.path,
        resolve: () => {
          active -= 1;
          request.resolve();
          admit();
        },
      });
    }
  };
  const transport = jest.fn(
    (url: string) =>
      new Promise<string>((resolve) => {
        queued.push({
          path: new URL(url, 'https://console.test').pathname,
          resolve: () => resolve('response'),
        });
        admit();
      }),
  );
  return { pending, started, transport };
};

const createPrefetchClient = (
  transport: (url: string) => Promise<string>,
): ConsoleApiClient =>
  ({
    fetchItemBody: async (url: string) => transport(`${url}/api/itembody`),
    fetchComments: async (url: string) => {
      await transport(`${url}/api/comments`);
      return comments();
    },
    fetchPrFiles: async (url: string) => transport(`${url}/api/files`),
    fetchPrCommits: async (url: string) => transport(`${url}/api/commits`),
    fetchRelatedPrs: async (url: string) => transport(`${url}/api/related`),
    fetchIssueState: async (url: string) => {
      await transport(`${url}/api/issuestate`);
      return {
        state: 'open',
        merged: false,
        isPullRequest: false,
        title: null,
        stateReason: null,
      };
    },
    fetchPullRequestStatus: async (url: string) => {
      await transport(`${url}/api/prstatus`);
      return { state: null, merged: false };
    },
  }) as unknown as ConsoleApiClient;

const comments = (): ConsoleComment[] => [
  {
    id: 1,
    author: 'bot',
    body: 'Summary text',
    createdAt: '2026-08-31T01:00:00.000Z',
  },
];

describe('opened item request priority', () => {
  it('starts opened item reads before completing all 76 background summaries', async () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 2,
      visibleBackgroundLimit: 6,
    });
    const { pending, started, transport } = createTransport();
    const commentsCache = new ResourceCache<ConsoleComment[]>(async (url) => {
      await transport(url);
      return comments();
    });
    const items = Array.from({ length: 76 }, (_, index) => makeItem(index));
    const bodyCache = new ResourceCache<string>(async (url) => transport(url));
    const openedCommentsCache = new ResourceCache<string>(async (url) =>
      transport(url),
    );
    const titleCache = new ResourceCache<string>(async (url) => transport(url));
    const summaries = renderHook(() =>
      useConsolePrsTabSummaries(items, commentsCache, true, gate),
    );
    const detailPrefetcher = createItemDetailPrefetcher({
      client: createPrefetchClient(transport),
      gate,
      signatureStore: { load: () => ({}), save: jest.fn() },
      hasLocalCopy: async () => false,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });
    await detailPrefetcher.enqueue([
      { url: '/prefetch/one', isPr: false, signature: 'one' },
      { url: '/prefetch/two', isPr: false, signature: 'two' },
    ]);
    const imagePrefetcher = createImagePrefetcher({
      gate,
      concurrency: 3,
      buildProxyUrl: (src) => src,
      fetchImage: async (url) => {
        await transport(url);
      },
    });
    imagePrefetcher.enqueue('item-one', [
      '![one](https://github.com/user-attachments/assets/one)',
      '![two](https://github.com/user-attachments/assets/two)',
    ]);
    await Promise.resolve();
    const openedPaths = ['/api/itembody', '/api/comments', '/api/issuetitle'];
    const startedBeforeOpenedReads = started.length;
    const admittedBackground = pending.splice(0);
    renderHook(() =>
      useConsoleResource(bodyCache, 'opened-body', '/api/itembody', '', gate),
    );
    renderHook(() =>
      useConsoleResource(
        openedCommentsCache,
        'opened-comments',
        '/api/comments',
        '',
        gate,
      ),
    );
    renderHook(() =>
      useConsoleResource(
        titleCache,
        'opened-title',
        '/api/issuetitle',
        '',
        gate,
      ),
    );

    for (const request of admittedBackground) {
      await act(async () => {
        request.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      if (!openedPaths.every((path) => started.includes(path))) {
        expect(
          started
            .slice(startedBeforeOpenedReads)
            .every((path) => openedPaths.includes(path)),
        ).toBe(true);
      }
    }
    await waitFor(() => {
      expect(started).toEqual(expect.arrayContaining(openedPaths));
    });

    for (let iteration = 0; iteration < 100; iteration += 1) {
      await act(async () => {
        for (const request of pending.splice(0)) {
          request.resolve();
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      if (Object.keys(summaries.result.current).length === 76) {
        break;
      }
    }
    await waitFor(() =>
      expect(Object.keys(summaries.result.current)).toHaveLength(76),
    );
  });
});
