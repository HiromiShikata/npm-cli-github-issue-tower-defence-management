import { renderHook } from '@testing-library/react';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import type { ConsoleListItem } from '../logic/types';
import { useConsoleImageProtection } from './useConsoleImageProtection';

jest.mock('../lib/consoleImagePrefetch', () => ({
  sharedConsoleImagePrefetcher: {
    protectItems: jest.fn(),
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

describe('useConsoleImageProtection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('passes the selected item first, followed by the displayed tab items in list order', () => {
    const items = [makeItem(1), makeItem(2)];

    renderHook(() => useConsoleImageProtection(items, makeItem(3)));

    expect(sharedConsoleImagePrefetcher.protectItems).toHaveBeenCalledWith([
      'https://github.com/o/r/issues/3',
      'https://github.com/o/r/issues/1',
      'https://github.com/o/r/issues/2',
    ]);
  });

  it('lists a selected item that is also in the displayed tab only once, first', () => {
    const items = [makeItem(1), makeItem(2), makeItem(3)];

    renderHook(() => useConsoleImageProtection(items, makeItem(2)));

    expect(sharedConsoleImagePrefetcher.protectItems).toHaveBeenCalledWith([
      'https://github.com/o/r/issues/2',
      'https://github.com/o/r/issues/1',
      'https://github.com/o/r/issues/3',
    ]);
  });

  it('protects only the displayed tab items when nothing is selected', () => {
    const items = [makeItem(1)];

    renderHook(() => useConsoleImageProtection(items, null));

    expect(sharedConsoleImagePrefetcher.protectItems).toHaveBeenCalledWith([
      'https://github.com/o/r/issues/1',
    ]);
  });

  it('protects again when the displayed tab items change', () => {
    const first = [makeItem(1)];
    const second = [makeItem(2)];
    const { rerender } = renderHook(
      ({ items }) => useConsoleImageProtection(items, null),
      { initialProps: { items: first } },
    );

    rerender({ items: second });

    expect(sharedConsoleImagePrefetcher.protectItems).toHaveBeenLastCalledWith([
      'https://github.com/o/r/issues/2',
    ]);
    expect(sharedConsoleImagePrefetcher.protectItems).toHaveBeenCalledTimes(2);
  });

  it('passes changed shown and other board data to image protection', () => {
    const firstGroups = [{ boardKey: 'alpha', itemUrls: ['alpha-old'] }];
    const secondGroups = [
      { boardKey: 'alpha', itemUrls: ['alpha-new'] },
      { boardKey: 'beta', itemUrls: ['beta-new'] },
    ];
    const { rerender } = renderHook(
      ({ boardGroups }) => useConsoleImageProtection([], null, boardGroups),
      { initialProps: { boardGroups: firstGroups } },
    );

    rerender({ boardGroups: secondGroups });

    expect(sharedConsoleImagePrefetcher.protectItems).toHaveBeenLastCalledWith(
      [],
      secondGroups,
    );
  });
});
