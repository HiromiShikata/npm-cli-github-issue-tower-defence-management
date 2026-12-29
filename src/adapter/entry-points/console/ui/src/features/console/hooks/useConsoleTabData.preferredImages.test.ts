import 'fake-indexeddb/auto';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import type { ConsoleStoredLists } from '../lib/consoleListSync';
import { prefetchUpdatedItems } from './useConsoleTabData';

jest.mock('../lib/consoleItemDetailPrefetch', () => ({
  ...jest.requireActual('../lib/consoleItemDetailPrefetch'),
  enqueueConsoleItemDetailPrefetch: jest.fn(),
  warmStoredConsoleItemDetails: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../lib/consoleImagePrefetch', () => {
  const actual = jest.requireActual('../lib/consoleImagePrefetch');
  return {
    ...actual,
    sharedConsoleImagePrefetcher: {
      ...actual.sharedConsoleImagePrefetcher,
      setPreferredItemUrls: jest.fn(),
    },
  };
});

type Item = {
  projectItemId: string;
  itemId: string;
  url: string;
  title: string;
  updatedAt: string;
};

const item = (id: string, updatedAt: string): Item => ({
  projectItemId: id,
  itemId: id,
  url: `https://github.com/acme/repo/issues/${id}`,
  title: id,
  updatedAt,
});

const awaitingOwnerLists = (items: Item[]): ConsoleStoredLists =>
  ({
    pjcode: 'acme',
    revision: 11,
    tabs: {
      prs: {
        document: { statusOptions: [] },
        hasItems: true,
        order: items.map(({ projectItemId }) => projectItemId),
        rows: Object.fromEntries(
          items.map((value) => [value.projectItemId, value]),
        ),
      },
    },
  }) as unknown as ConsoleStoredLists;

const setPreferredItemUrls =
  sharedConsoleImagePrefetcher.setPreferredItemUrls as unknown as jest.Mock;

describe('prefetchUpdatedItems marks images to fetch first', () => {
  beforeEach(() => {
    setPreferredItemUrls.mockClear();
  });

  it('prefers the awaiting-owner items when the tab has no earlier snapshot', () => {
    const items = [
      item('item-1', '2026-12-29T00:00:00Z'),
      item('item-2', '2026-12-29T00:00:00Z'),
    ];

    prefetchUpdatedItems(awaitingOwnerLists(items), undefined);

    expect(setPreferredItemUrls).toHaveBeenLastCalledWith(
      items.map((value) => value.url),
    );
  });

  it('prefers the updated items together with the awaiting-owner items', () => {
    const previousItem = item('item-1', '2026-12-28T00:00:00Z');
    const items = [
      item('item-1', '2026-12-29T00:00:00Z'),
      item('item-2', '2026-12-28T00:00:00Z'),
    ];
    const previousSnapshots = {
      prs: { items: [previousItem, items[1]], stories: [] },
    } as unknown as Parameters<typeof prefetchUpdatedItems>[1];

    prefetchUpdatedItems(awaitingOwnerLists(items), previousSnapshots);

    expect(setPreferredItemUrls).toHaveBeenLastCalledWith(
      expect.arrayContaining([items[0].url, items[1].url]),
    );
    expect(setPreferredItemUrls.mock.calls.at(-1)?.[0]).toHaveLength(2);
  });
});
