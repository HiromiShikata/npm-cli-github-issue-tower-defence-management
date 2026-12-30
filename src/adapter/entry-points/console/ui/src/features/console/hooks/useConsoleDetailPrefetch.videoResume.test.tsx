import { renderHook } from '@testing-library/react';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import { ResourceCache } from '../lib/resourceCache';
import type { ConsoleListItem } from '../logic/types';
import type { ConsoleCaches } from './useConsoleCaches';
import { useConsoleDetailPrefetch } from './useConsoleDetailPrefetch';

jest.mock('../lib/consoleImagePrefetch', () => ({
  sharedConsoleImagePrefetcher: {
    prioritize: jest.fn(),
    setOpenItemUrl: jest.fn(),
    retryFailedVideoPrefetch: jest.fn(),
  },
}));

const makeItem = (number: number): ConsoleListItem => ({
  number,
  title: `Item ${number}`,
  url: `https://github.com/o/r/issues/${number}`,
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: `PVTI_${number}`,
  itemId: `PVTI_${number}`,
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
});

const buildCaches = (): ConsoleCaches => {
  const never = () => new Promise<never>(() => {});
  return {
    client: {} as ConsoleCaches['client'],
    body: new ResourceCache<string>(never),
    comments: new ResourceCache(never),
    crossReferences: new ResourceCache(never),
    files: new ResourceCache(never),
    commits: new ResourceCache(never),
    relatedPrs: new ResourceCache(never),
    state: new ResourceCache(never),
    prStatus: new ResourceCache(never),
  };
};

describe('useConsoleDetailPrefetch video resume on return', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('restarts a finished video run after leaving and returning once images are complete', () => {
    const task = makeItem(1);
    const otherTask = makeItem(2);
    const { rerender } = renderHook(
      ({ selectedItem }) =>
        useConsoleDetailPrefetch(buildCaches(), selectedItem, [
          task,
          otherTask,
        ]),
      { initialProps: { selectedItem: task } },
    );

    rerender({ selectedItem: otherTask });
    rerender({ selectedItem: task });

    expect(
      Reflect.get(sharedConsoleImagePrefetcher, 'retryFailedVideoPrefetch'),
    ).toHaveBeenCalledWith(task.url);
  });

  it('does not duplicate a video run when the selected item remains unchanged', () => {
    const task = makeItem(1);
    renderHook(
      ({ selectedItem }) =>
        useConsoleDetailPrefetch(buildCaches(), selectedItem, [task]),
      { initialProps: { selectedItem: task } },
    );

    expect(
      Reflect.get(sharedConsoleImagePrefetcher, 'retryFailedVideoPrefetch'),
    ).not.toHaveBeenCalled();
  });
});
