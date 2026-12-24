import type { ConsoleStoryRenderEntry } from './consoleStoryHideFilters';
import {
  CONSOLE_STORY_SEARCH_QUERY_PARAM,
  matchesConsoleStorySearchQuery,
  readConsoleStorySearchQueryFromSearch,
  searchConsoleStoryRenderEntries,
  writeConsoleStorySearchQueryIntoSearch,
} from './consoleStorySearch';
import type { ConsoleListItem, ConsoleStoryEntry } from './types';

const makeItem = (number: number, title: string): ConsoleListItem => ({
  number,
  title,
  url: `https://github.com/demo/repo/issues/${number}`,
  repo: 'demo/repo',
  nameWithOwner: 'demo/repo',
  projectItemId: `item-${number}`,
  itemId: `item-${number}`,
  isPr: false,
  story: 'Invented story',
  status: 'Preparation',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-13T08:18:45.000Z',
  relatedOpenPullRequestUrls: [],
});

const makeStory = (
  storyName: string,
  description: string,
  items: ConsoleListItem[],
): ConsoleStoryEntry => ({
  storyName,
  storyOptionId: storyName.toLowerCase().replaceAll(' ', '-'),
  color: 'BLUE',
  description,
  openItemCount: items.length,
  storyViewUrl: null,
  items,
});

const makeRenderEntry = (
  storyName: string,
  description: string,
  visibleItems: ConsoleListItem[],
): ConsoleStoryRenderEntry => ({
  entry: makeStory(storyName, description, visibleItems),
  visibleItems,
  badgeCount: visibleItems.length,
});

describe('console story search URL helpers', () => {
  it('exports the q query parameter name', () => {
    expect(CONSOLE_STORY_SEARCH_QUERY_PARAM).toBe('q');
  });

  it.each([
    { search: '', query: '' },
    { search: '?status=Open', query: '' },
    { search: '?status=Open&q=Road%20map', query: 'Road map' },
    { search: '?q=Road+map', query: 'Road map' },
    { search: '?q=Road%20map', query: 'Road map' },
    { search: '?status=Open&q=a+b', query: 'a b' },
    { search: '?q=%E6%97%A5%E6%9C%AC%E8%AA%9E', query: '日本語' },
    { search: '?q=one&q=two', query: 'one' },
  ])('reads q from $search', ({ search, query }) => {
    expect(readConsoleStorySearchQueryFromSearch(search)).toBe(query);
  });

  it.each([
    { search: '', query: 'Road map', expected: '?q=Road%20map' },
    {
      search: '?status=Open&view=stories',
      query: '日本語 / A&B',
      expected:
        '?status=Open&view=stories&q=%E6%97%A5%E6%9C%AC%E8%AA%9E%20%2F%20A%26B',
    },
    {
      search: '?status=Open&q=old&view=stories',
      query: 'new',
      expected: '?status=Open&q=new&view=stories',
    },
    { search: '?status=Open&q=old', query: '', expected: '?status=Open' },
    { search: '?q=old', query: '', expected: '' },
  ])(
    'writes q while preserving other parameters for $search',
    ({ search, query, expected }) => {
      expect(writeConsoleStorySearchQueryIntoSearch(search, query)).toBe(
        expected,
      );
    },
  );

  it('reads a space after URLSearchParams serializes the written search', () => {
    const writtenSearch = writeConsoleStorySearchQueryIntoSearch(
      '?status=Open',
      'Road map',
    );
    const serializedSearch = `?${new URLSearchParams(writtenSearch).toString()}`;

    expect(readConsoleStorySearchQueryFromSearch(serializedSearch)).toBe(
      'Road map',
    );
  });
});

describe('matchesConsoleStorySearchQuery', () => {
  it.each([
    { query: '', text: '', expected: true },
    { query: '', text: 'Anything', expected: true },
    { query: 'road', text: 'Road map', expected: true },
    { query: 'ROAD', text: 'road map', expected: true },
    { query: '日本 語', text: '日本 語の計画', expected: true },
    { query: 'road map', text: 'road  map', expected: false },
    { query: 'map', text: 'Road plan', expected: false },
  ])('matches $query against $text', ({ query, text, expected }) => {
    expect(matchesConsoleStorySearchQuery(query, text)).toBe(expected);
  });
});

describe('searchConsoleStoryRenderEntries', () => {
  const nameMatchItems = [
    makeItem(1, 'Unrelated task'),
    makeItem(2, 'Second task'),
  ];
  const taskMatchItems = [
    makeItem(3, 'Prepare report'),
    makeItem(4, 'Other work'),
  ];
  const entries = [
    makeRenderEntry('Road map', 'Planning details', nameMatchItems),
    makeRenderEntry('Operations', 'Road map description', []),
    makeRenderEntry('Operations work', '', taskMatchItems),
    makeRenderEntry('No match', '', [makeItem(5, 'Different title')]),
  ];

  it('returns all entries unchanged and collapsed for an empty query', () => {
    expect(
      searchConsoleStoryRenderEntries({
        entries,
        query: '',
        hideEmptyStories: true,
      }),
    ).toEqual(entries.map((entry) => ({ ...entry, expandedBySearch: false })));
  });

  it.each([
    {
      name: 'story name match keeps all tasks collapsed',
      query: 'ROAD MAP',
      hideEmptyStories: true,
      expected: [
        {
          story: 'Road map',
          items: ['Unrelated task', 'Second task'],
          expanded: false,
        },
      ],
    },
    {
      name: 'drops a name-matched story with no items when hide empty stories is on',
      query: 'road map',
      hideEmptyStories: true,
      expected: [],
      entries: [makeRenderEntry('Road map', '', [])],
    },
    {
      name: 'keeps a name-matched story with no items when hide empty stories is off',
      query: 'road map',
      hideEmptyStories: false,
      expected: [{ story: 'Road map', items: [], expanded: false }],
      entries: [makeRenderEntry('Road map', '', [])],
    },
    {
      name: 'task match keeps only matching tasks and expands every matching story',
      query: 'prepare',
      hideEmptyStories: false,
      expected: [
        { story: 'Operations work', items: ['Prepare report'], expanded: true },
      ],
    },
  ])(
    '$name',
    ({ query, hideEmptyStories, expected, entries: testEntries = entries }) => {
      const result = searchConsoleStoryRenderEntries({
        entries: testEntries,
        query,
        hideEmptyStories,
      });
      expect(
        result.map(({ entry, visibleItems, expandedBySearch }) => ({
          story: entry.storyName,
          items: visibleItems.map((item) => item.title),
          expanded: expandedBySearch,
        })),
      ).toEqual(expected);
    },
  );

  it('drops a no-match story regardless of hideEmptyStories and drops an empty name match when hideEmptyStories is on', () => {
    const result = searchConsoleStoryRenderEntries({
      entries,
      query: 'road',
      hideEmptyStories: true,
    });
    expect(result.map(({ entry }) => entry.storyName)).toEqual(['Road map']);
  });

  it('keeps a name or description match with zero tasks when hideEmptyStories is off', () => {
    const result = searchConsoleStoryRenderEntries({
      entries,
      query: 'road',
      hideEmptyStories: false,
    });
    expect(
      result.map(({ entry, badgeCount }) => [entry.storyName, badgeCount]),
    ).toEqual([
      ['Road map', 2],
      ['Operations', 0],
    ]);
  });
});
