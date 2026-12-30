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

describe('useConsoleDetailPrefetch open item wiring', () => {
  it('records the selected item URL as the open item', () => {
    const item = makeItem(1);
    renderHook(() => useConsoleDetailPrefetch(buildCaches(), item, [item]));

    expect(
      Reflect.get(sharedConsoleImagePrefetcher, 'setOpenItemUrl'),
    ).toHaveBeenCalledWith(item.url);
  });

  it('clears the open item URL when selection is cleared', () => {
    renderHook(() => useConsoleDetailPrefetch(buildCaches(), null, []));

    expect(
      Reflect.get(sharedConsoleImagePrefetcher, 'setOpenItemUrl'),
    ).toHaveBeenCalledWith(null);
  });
});
