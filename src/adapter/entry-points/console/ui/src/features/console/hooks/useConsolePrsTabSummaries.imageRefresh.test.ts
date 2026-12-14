import { act, renderHook } from '@testing-library/react';
import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleComment, ConsoleListItem } from '../logic/types';
import { useConsolePrsTabSummaries } from './useConsolePrsTabSummaries';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';

jest.mock('../lib/consoleImagePrefetch', () => ({
  sharedConsoleImagePrefetcher: { enqueue: jest.fn() },
}));

const item: ConsoleListItem = {
  number: 1,
  title: 'Task',
  url: 'https://github.com/o/r/issues/1',
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: 'item-1',
  itemId: 'item-1',
  isPr: false,
  story: '',
  status: 'Todo',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-12-14T00:00:00Z',
  relatedOpenPullRequestUrls: [],
};

describe('comment image prefetch on snapshot refresh', () => {
  it('enqueues a newly refreshed comment image without opening the task', async () => {
    let comments: ConsoleComment[] = [];
    const cache = new ResourceCache<ConsoleComment[]>(async () => comments);
    renderHook(() => useConsolePrsTabSummaries([item], cache, true));
    comments = [
      {
        id: 2,
        author: 'bot',
        body: '![new](https://team.githubusercontent.com/new-comment)',
        createdAt: '2026-12-14T00:01:00Z',
      },
    ];

    await act(async () => {
      await cache.refresh('o/r#1', item.url);
    });

    expect(sharedConsoleImagePrefetcher.enqueue).toHaveBeenCalledWith(
      item.url,
      [comments[0].body],
    );
  });
});
