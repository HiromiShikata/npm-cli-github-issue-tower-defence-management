import { renderHook, waitFor } from '@testing-library/react';
import { useConsolePrsTabSummaries } from '../hooks/useConsolePrsTabSummaries';
import { useConsoleResource } from '../hooks/useConsoleResource';
import type { ConsoleComment, ConsoleListItem } from '../logic/types';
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
  resolve: (value: string) => void;
};

const createTransport = () => {
  const pending: PendingRequest[] = [];
  const started: string[] = [];
  const transport = jest.fn(
    (url: string) =>
      new Promise<string>((resolve) => {
        started.push(new URL(url, 'https://console.test').pathname);
        pending.push({
          path: new URL(url, 'https://console.test').pathname,
          resolve,
        });
      }),
  );
  return { pending, started, transport };
};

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
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 2 });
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
    let resolveForeground!: () => void;
    const foreground = gate.runForeground(
      () =>
        new Promise<void>((resolve) => {
          resolveForeground = resolve;
        }),
    );

    const summaries = renderHook(() =>
      useConsolePrsTabSummaries(items, commentsCache, true, gate),
    );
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

    expect(started.filter((path) => path === '/api/comments')).toHaveLength(0);
    resolveForeground();
    await foreground;
    await waitFor(() => expect(started).toContain('/api/itembody'));
    expect(started.slice(0, 3)).toEqual([
      '/api/itembody',
      '/api/comments',
      '/api/issuetitle',
    ]);

    for (let iteration = 0; iteration < 100; iteration += 1) {
      for (const request of pending.splice(0)) {
        request.resolve(
          request.path === '/api/comments' ? 'opened comments' : 'opened',
        );
      }
      if (Object.keys(summaries.result.current).length === 76) {
        break;
      }
      await Promise.resolve();
    }
    await waitFor(() =>
      expect(Object.keys(summaries.result.current)).toHaveLength(76),
    );
  });
});
