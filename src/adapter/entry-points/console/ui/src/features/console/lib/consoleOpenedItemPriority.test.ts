import { renderHook, waitFor } from '@testing-library/react';
import { useConsoleResource } from '../hooks/useConsoleResource';
import type { ConsoleComment } from '../logic/types';
import type { ConsoleApiClient } from './consoleApi';
import { createImagePrefetcher } from './consoleImagePrefetch';
import { createItemDetailPrefetcher } from './consoleItemDetailPrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import { ResourceCache } from './resourceCache';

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
    fetchCrossReferences: async () => [],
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
  // The raised detail and image lanes (see consoleRequestPriorityGate.ts) let
  // background requests fill all six transport slots, which is the browser's
  // per-host connection cap in production. Opened item reads therefore wait
  // for one background request to complete, and then must start before any
  // further background request is admitted.
  it('starts opened item reads as soon as one background request completes', async () => {
    const gate = createConsoleRequestPriorityGate({
      backgroundLimit: 2,
      visibleBackgroundLimit: 3,
    });
    const { pending, started, transport } = createTransport();
    const bodyCache = new ResourceCache<string>(async (url) => transport(url));
    const openedCommentsCache = new ResourceCache<string>(async (url) =>
      transport(url),
    );
    const titleCache = new ResourceCache<string>(async (url) => transport(url));
    const detailPrefetcher = createItemDetailPrefetcher({
      client: createPrefetchClient(transport),
      gate,
      signatureStore: { load: () => ({}), save: jest.fn() },
      hasLocalCopy: async () => false,
      concurrency: 4,
      onNetworkFailure: jest.fn(),
    });
    await detailPrefetcher.enqueue([
      {
        url: '/prefetch/one',
        isPr: false,
        loadsRelatedPullRequests: false,
        signature: 'one',
      },
      {
        url: '/prefetch/two',
        isPr: false,
        loadsRelatedPullRequests: false,
        signature: 'two',
      },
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
    await waitFor(() => {
      expect(pending).toHaveLength(6);
    });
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

    await waitFor(() => {
      expect(transport.mock.calls.map(([url]) => url)).toEqual(
        expect.arrayContaining(['/api/itembody', '/api/comments']),
      );
    });
    const startedBeforeCompletion = started.length;
    expect(started).not.toContain('/api/itembody');

    pending[0].resolve();

    await waitFor(() => {
      expect(started).toContain('/api/itembody');
    });
    expect(started.slice(startedBeforeCompletion)).toEqual(['/api/itembody']);
  });
});
