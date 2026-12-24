import { describe, expect, it } from 'vitest';
import type { ProjectItem } from '../../../../domain/ProjectItem';
import type { Story } from '../../../../domain/Story';
import { buildStoryTabRows, buildStoryTabSummary } from './storyTabRows';

const createStory = (
  storyOptionId: string,
  overrides: Partial<Story> = {},
): Story => ({
  storyOptionId,
  name: `Name of ${storyOptionId}`,
  color: 'BLUE',
  description: `Description of ${storyOptionId}`,
  order: 1,
  ...overrides,
});

const createItem = (
  projectItemId: string,
  overrides: Partial<ProjectItem> = {},
): ProjectItem => ({
  projectItemId,
  kind: 'Issue',
  number: 1,
  title: `Title of ${projectItemId}`,
  status: 'In Progress',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
  ...overrides,
});

const rowIds = (rows: ReturnType<typeof buildStoryTabRows>): string[] =>
  rows.map((row) => row.storyOptionId);

const itemIds = (items: ProjectItem[]): string[] =>
  items.map((item) => item.projectItemId);

describe('buildStoryTabRows', () => {
  it('returns stories sorted by ascending order regardless of input order', () => {
    const cases: {
      name: string;
      stories: Story[];
      expectedRowIds: string[];
    }[] = [
      {
        name: 'descending input',
        stories: [
          createStory('story-c', { order: 3 }),
          createStory('story-b', { order: 2 }),
          createStory('story-a', { order: 1 }),
        ],
        expectedRowIds: ['story-a', 'story-b', 'story-c'],
      },
      {
        name: 'shuffled input',
        stories: [
          createStory('story-b', { order: 2 }),
          createStory('story-c', { order: 3 }),
          createStory('story-a', { order: 1 }),
        ],
        expectedRowIds: ['story-a', 'story-b', 'story-c'],
      },
      {
        name: 'already ascending input',
        stories: [
          createStory('story-a', { order: 1 }),
          createStory('story-b', { order: 5 }),
        ],
        expectedRowIds: ['story-a', 'story-b'],
      },
    ];

    for (const testCase of cases) {
      expect(
        rowIds(buildStoryTabRows({ stories: testCase.stories, items: [] })),
        testCase.name,
      ).toEqual(testCase.expectedRowIds);
    }
  });

  it('hides stories whose color is GRAY and keeps stories of other colors', () => {
    const cases: { color: string; isReturned: boolean }[] = [
      { color: 'GRAY', isReturned: false },
      { color: 'RED', isReturned: true },
      { color: 'BLUE', isReturned: true },
    ];

    for (const testCase of cases) {
      const rows = buildStoryTabRows({
        stories: [createStory('story-a', { color: testCase.color })],
        items: [],
      });
      expect(rows.length === 1, testCase.color).toBe(testCase.isReturned);
    }
  });

  it('copies storyOptionId, name, color and description from the story into each row', () => {
    const story = createStory('story-a', {
      name: 'Alpha',
      color: 'RED',
      description: 'First story',
      order: 1,
    });

    const rows = buildStoryTabRows({ stories: [story], items: [] });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      storyOptionId: 'story-a',
      name: 'Alpha',
      color: 'RED',
      description: 'First story',
    });
  });

  it('gives each row exactly the items of its story in the input relative order', () => {
    const stories = [
      createStory('story-a', { order: 1 }),
      createStory('story-b', { order: 2 }),
    ];
    const items = [
      createItem('item-1', { storyOptionId: 'story-a' }),
      createItem('item-2', { storyOptionId: 'story-b' }),
      createItem('item-3', { storyOptionId: 'story-a' }),
      createItem('item-4', { storyOptionId: 'story-b' }),
      createItem('item-5', { storyOptionId: 'story-a' }),
    ];

    const rows = buildStoryTabRows({ stories, items });

    const expectedByRowId: Record<string, string[]> = {
      'story-a': ['item-1', 'item-3', 'item-5'],
      'story-b': ['item-2', 'item-4'],
    };
    for (const row of rows) {
      expect(itemIds(row.items), row.storyOptionId).toEqual(
        expectedByRowId[row.storyOptionId],
      );
    }
  });

  it('excludes closed items and Done items from every row and keeps other items', () => {
    const cases: {
      name: string;
      item: Partial<ProjectItem>;
      isKept: boolean;
    }[] = [
      {
        name: 'closed item',
        item: { isClosed: true, status: 'In Progress' },
        isKept: false,
      },
      {
        name: 'Done item that is not closed',
        item: { isClosed: false, status: 'Done' },
        isKept: false,
      },
      {
        name: 'open item in progress',
        item: { isClosed: false, status: 'In Progress' },
        isKept: true,
      },
      {
        name: 'open item with null status',
        item: { isClosed: false, status: null },
        isKept: true,
      },
    ];

    for (const testCase of cases) {
      const item = createItem('item-target', {
        storyOptionId: 'story-a',
        ...testCase.item,
      });
      const rows = buildStoryTabRows({
        stories: [createStory('story-a')],
        items: [item],
      });
      const includedIds = rows.flatMap((row) => itemIds(row.items));
      expect(includedIds.includes('item-target'), testCase.name).toBe(
        testCase.isKept,
      );
    }
  });

  it('places items with null or unmatched storyOptionId in no row', () => {
    const stories = [createStory('story-a')];
    const items = [
      createItem('item-null', { storyOptionId: null }),
      createItem('item-unknown', { storyOptionId: 'story-missing' }),
      createItem('item-matched', { storyOptionId: 'story-a' }),
    ];

    const rows = buildStoryTabRows({ stories, items });

    const includedIds = rows.flatMap((row) => itemIds(row.items));
    expect(includedIds).toEqual(['item-matched']);
  });

  it('sets badgeCount to the number of the row visible items', () => {
    const stories = [
      createStory('story-a', { order: 1 }),
      createStory('story-b', { order: 2 }),
    ];
    const items = [
      createItem('item-1', { storyOptionId: 'story-a' }),
      createItem('item-2', { storyOptionId: 'story-a', isClosed: true }),
      createItem('item-3', { storyOptionId: 'story-a' }),
      createItem('item-4', { storyOptionId: 'story-b', status: 'Done' }),
      createItem('item-5', { storyOptionId: 'story-b' }),
    ];

    const rows = buildStoryTabRows({ stories, items });

    const expectedBadgeByRowId: Record<string, number> = {
      'story-a': 2,
      'story-b': 1,
    };
    for (const row of rows) {
      expect(row.badgeCount, row.storyOptionId).toBe(row.items.length);
      expect(row.badgeCount, row.storyOptionId).toBe(
        expectedBadgeByRowId[row.storyOptionId],
      );
    }
  });

  it('returns a story with no visible items with badgeCount 0 and an empty items array', () => {
    const stories = [createStory('story-a')];
    const items = [
      createItem('item-closed', { storyOptionId: 'story-a', isClosed: true }),
    ];

    const rows = buildStoryTabRows({ stories, items });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.badgeCount).toBe(0);
    expect(rows[0]?.items).toEqual([]);
  });
});

describe('buildStoryTabSummary', () => {
  it('counts stories and tasks with the visible and total values', () => {
    const cases: {
      name: string;
      stories: Story[];
      items: ProjectItem[];
      expected: {
        visibleStoryCount: number;
        totalStoryCount: number;
        visibleTaskCount: number;
        totalTaskCount: number;
      };
    }[] = [
      {
        name: 'GRAY story hidden and closed or Done items excluded from visible counts',
        stories: [
          createStory('story-a', { order: 1 }),
          createStory('story-gray', { order: 2, color: 'GRAY' }),
        ],
        items: [
          createItem('item-1', { storyOptionId: 'story-a' }),
          createItem('item-2', { storyOptionId: 'story-a', isClosed: true }),
          createItem('item-3', { storyOptionId: 'story-a', status: 'Done' }),
          createItem('item-4', { storyOptionId: 'story-gray' }),
          createItem('item-5', { storyOptionId: 'story-gray', isClosed: true }),
          createItem('item-6', { storyOptionId: null }),
        ],
        expected: {
          visibleStoryCount: 1,
          totalStoryCount: 2,
          visibleTaskCount: 1,
          totalTaskCount: 5,
        },
      },
      {
        name: 'every story visible and every item open',
        stories: [
          createStory('story-a', { order: 1 }),
          createStory('story-b', { order: 2 }),
        ],
        items: [
          createItem('item-1', { storyOptionId: 'story-a' }),
          createItem('item-2', { storyOptionId: 'story-b' }),
        ],
        expected: {
          visibleStoryCount: 2,
          totalStoryCount: 2,
          visibleTaskCount: 2,
          totalTaskCount: 2,
        },
      },
    ];

    for (const testCase of cases) {
      expect(
        buildStoryTabSummary({
          stories: testCase.stories,
          items: testCase.items,
        }),
        testCase.name,
      ).toEqual(testCase.expected);
    }
  });

  it('returns zero for all four counts when there are no stories and no items', () => {
    expect(buildStoryTabSummary({ stories: [], items: [] })).toEqual({
      visibleStoryCount: 0,
      totalStoryCount: 0,
      visibleTaskCount: 0,
      totalTaskCount: 0,
    });
  });
});
