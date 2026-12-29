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
  },
}));

const makeItem = (
  number: number,
  overrides: Partial<ConsoleListItem> = {},
): ConsoleListItem => ({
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
  ...overrides,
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

describe('useConsoleDetailPrefetch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    const idleWindow = window as unknown as Record<string, unknown>;
    idleWindow.requestIdleCallback = undefined;
    idleWindow.cancelIdleCallback = undefined;
  });

  afterEach(() => {
    jest.runAllTimers();
    jest.useRealTimers();
  });

  it('is disabled and schedules no prefetch for issue items', () => {
    const caches = buildCaches();
    const bodyPrefetch = jest.spyOn(caches.body, 'prefetch');
    const statePrefetch = jest.spyOn(caches.state, 'prefetch');
    const commentsPrefetch = jest.spyOn(caches.comments, 'prefetch');
    const relatedPrefetch = jest.spyOn(caches.relatedPrs, 'prefetch');
    const items = [makeItem(1), makeItem(2), makeItem(3)];
    renderHook(() => useConsoleDetailPrefetch(caches, items[0], items));
    jest.runAllTimers();

    expect(bodyPrefetch).not.toHaveBeenCalled();
    expect(statePrefetch).not.toHaveBeenCalled();
    expect(commentsPrefetch).not.toHaveBeenCalled();
    expect(relatedPrefetch).not.toHaveBeenCalled();
  });

  it('is disabled and schedules no prefetch for pull request items', () => {
    const caches = buildCaches();
    const filesPrefetch = jest.spyOn(caches.files, 'prefetch');
    const commitsPrefetch = jest.spyOn(caches.commits, 'prefetch');
    const prStatusPrefetch = jest.spyOn(caches.prStatus, 'prefetch');
    const items = [
      makeItem(1),
      makeItem(2, { isPr: true, url: 'https://github.com/o/r/pull/2' }),
    ];
    renderHook(() => useConsoleDetailPrefetch(caches, items[0], items));
    jest.runAllTimers();

    expect(filesPrefetch).not.toHaveBeenCalled();
    expect(commitsPrefetch).not.toHaveBeenCalled();
    expect(prStatusPrefetch).not.toHaveBeenCalled();
  });

  it('does nothing when no item is selected', () => {
    const caches = buildCaches();
    const bodyPrefetch = jest.spyOn(caches.body, 'prefetch');
    const items = [makeItem(1), makeItem(2)];
    renderHook(() => useConsoleDetailPrefetch(caches, null, items));
    jest.runAllTimers();

    expect(bodyPrefetch).not.toHaveBeenCalled();
  });

  it('prioritizes the selected item image prefetch', () => {
    const caches = buildCaches();
    const items = [makeItem(1), makeItem(2)];
    const prioritize = Reflect.get(sharedConsoleImagePrefetcher, 'prioritize');

    renderHook(() => useConsoleDetailPrefetch(caches, items[0], items));

    expect(prioritize).toHaveBeenCalledWith(items[0].url);
  });

  it('does not prioritize image prefetch when no item is selected', () => {
    const caches = buildCaches();
    const items = [makeItem(1), makeItem(2)];
    const prioritize = Reflect.get(sharedConsoleImagePrefetcher, 'prioritize');

    renderHook(() => useConsoleDetailPrefetch(caches, null, items));

    expect(prioritize).not.toHaveBeenCalled();
  });

  it('does not prefetch when the selected item is the last in the list', () => {
    const caches = buildCaches();
    const bodyPrefetch = jest.spyOn(caches.body, 'prefetch');
    const items = [makeItem(1), makeItem(2)];
    renderHook(() => useConsoleDetailPrefetch(caches, items[1], items));
    jest.runAllTimers();

    expect(bodyPrefetch).not.toHaveBeenCalled();
  });
});
