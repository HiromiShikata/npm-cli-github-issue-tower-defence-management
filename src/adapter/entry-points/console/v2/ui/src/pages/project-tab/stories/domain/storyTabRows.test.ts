import { describe, expect, it } from 'vitest';
import type { ProjectItem } from '../../../../domain/ProjectItem';
import type { Story } from '../../../../domain/Story';
import {
  buildStoryTabRows,
  buildStoryTabSummary,
  DEFAULT_STORY_TAB_FILTER,
  isStoryTabTaskReactivationPending,
} from './storyTabRows';

const story = (
  storyOptionId: string,
  order: number,
  overrides: Partial<Story> = {},
): Story => ({
  storyOptionId,
  name: `Story ${storyOptionId}`,
  color: 'BLUE',
  description: `Description ${storyOptionId}`,
  order,
  ...overrides,
});

const item = (
  projectItemId: string,
  overrides: Partial<ProjectItem> = {},
): ProjectItem => ({
  projectItemId,
  kind: 'Issue',
  number: 1,
  title: `Task ${projectItemId}`,
  status: 'In Progress',
  storyOptionId: 'story-a',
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

describe('buildStoryTabRows', () => {
  it('applies the default archived filter, sorts stories, and preserves task order', () => {
    const rows = buildStoryTabRows({
      stories: [
        story('story-b', 2),
        story('story-archived', 0, { color: 'GRAY' }),
        story('story-a', 1),
      ],
      items: [item('item-2', { storyOptionId: 'story-a' }), item('item-1')],
      filter: DEFAULT_STORY_TAB_FILTER,
    });

    expect(rows.map((row) => row.storyOptionId)).toEqual([
      'story-a',
      'story-b',
    ]);
    expect(rows[0]?.items.map((value) => value.projectItemId)).toEqual([
      'item-2',
      'item-1',
    ]);
    expect(rows[0]?.isSearchExpanded).toBe(false);
  });

  it('filters statuses, triggered tasks, and empty stories in a table of filters', () => {
    const stories = [story('story-a', 1), story('story-b', 2)];
    const items = [
      item('active', { status: 'In Progress' }),
      item('done', { status: 'Done' }),
      item('triggered', {
        dependedIssueUrls: ['https://example.invalid/issue'],
      }),
    ];
    const cases = [
      {
        filter: { ...DEFAULT_STORY_TAB_FILTER, selectedStatuses: ['Done'] },
        rows: ['story-a'],
      },
      {
        filter: { ...DEFAULT_STORY_TAB_FILTER, hideTriggered: true },
        rows: ['story-a', 'story-b'],
      },
      {
        filter: { ...DEFAULT_STORY_TAB_FILTER, hideEmpty: true },
        rows: ['story-a'],
      },
    ];

    for (const testCase of cases) {
      const rows = buildStoryTabRows({
        stories,
        items,
        filter: testCase.filter,
      });
      expect(
        rows.map((row) => row.storyOptionId),
        JSON.stringify(testCase.filter),
      ).toEqual(testCase.rows);
    }
  });

  it('matches story metadata and task titles and expands only task matches', () => {
    const rows = buildStoryTabRows({
      stories: [
        story('story-a', 1, { name: 'Planning', description: 'Roadmap' }),
        story('story-b', 2),
      ],
      items: [
        item('item-a', { title: 'Release checklist' }),
        item('item-b', { storyOptionId: 'story-b', title: 'Other' }),
      ],
      filter: { ...DEFAULT_STORY_TAB_FILTER, searchQuery: 'checklist' },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.storyOptionId).toBe('story-a');
    expect(rows[0]?.isSearchExpanded).toBe(true);
    expect(rows[0]?.items.map((value) => value.projectItemId)).toEqual([
      'item-a',
    ]);
  });
});

describe('buildStoryTabSummary', () => {
  it('reports visible and total stories and tasks using the same filter semantics', () => {
    const summary = buildStoryTabSummary({
      stories: [
        story('story-a', 1),
        story('story-archived', 2, { color: 'GRAY' }),
      ],
      items: [
        item('open'),
        item('closed', { isClosed: true }),
        item('done', { status: 'Done' }),
        item('archived', { storyOptionId: 'story-archived' }),
        item('unassigned', { storyOptionId: null }),
      ],
      filter: DEFAULT_STORY_TAB_FILTER,
    });

    expect(summary).toEqual({
      visibleStoryCount: 1,
      totalStoryCount: 2,
      visibleTaskCount: 1,
      totalTaskCount: 4,
    });
  });
});

describe('isStoryTabTaskReactivationPending', () => {
  it('recognizes dependency and future trigger values without using local time', () => {
    const now = new Date('2026-12-24T10:00:00Z');
    const cases = [
      { item: item('none'), expected: false },
      {
        item: item('dependency', {
          dependedIssueUrls: ['https://example.invalid/1'],
        }),
        expected: true,
      },
      {
        item: item('future-date', {
          nextActionDate: new Date('2026-12-25T00:00:00Z'),
        }),
        expected: true,
      },
      { item: item('future-hour', { nextActionHour: 11 }), expected: true },
      { item: item('past-hour', { nextActionHour: 9 }), expected: false },
    ];

    for (const testCase of cases) {
      expect(
        isStoryTabTaskReactivationPending(testCase.item, now),
        testCase.item.projectItemId,
      ).toBe(testCase.expected);
    }
  });
});
