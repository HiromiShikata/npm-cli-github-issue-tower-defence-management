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
    const stories = [
      story('story-active', 1),
      story('story-done', 2),
      story('story-empty', 3),
      story('story-archived', 4, { color: 'GRAY' }),
    ];
    const items = [
      item('active', { storyOptionId: 'story-active', status: 'In Progress' }),
      item('done', { storyOptionId: 'story-done', status: 'Done' }),
      item('closed', {
        storyOptionId: 'story-active',
        status: 'Todo',
        isClosed: true,
      }),
      item('triggered', {
        storyOptionId: 'story-active',
        dependedIssueUrls: ['https://example.invalid/issue'],
      }),
    ];
    const cases = [
      {
        name: 'default status selection',
        filter: DEFAULT_STORY_TAB_FILTER,
        rows: ['story-active', 'story-done', 'story-empty'],
        summary: { visibleStoryCount: 3, visibleTaskCount: 3 },
      },
      {
        name: 'empty status selection shows Done and empty stories',
        filter: { ...DEFAULT_STORY_TAB_FILTER, selectedStatuses: [] },
        rows: ['story-active', 'story-done', 'story-empty'],
        summary: { visibleStoryCount: 3, visibleTaskCount: 3 },
      },
      {
        name: 'selected Done status keeps empty stories',
        filter: { ...DEFAULT_STORY_TAB_FILTER, selectedStatuses: ['Done'] },
        rows: ['story-active', 'story-done', 'story-empty'],
        summary: { visibleStoryCount: 3, visibleTaskCount: 2 },
      },
      {
        name: 'empty status selection respects hide empty',
        filter: {
          ...DEFAULT_STORY_TAB_FILTER,
          selectedStatuses: [],
          hideEmpty: true,
        },
        rows: ['story-active', 'story-done'],
        summary: { visibleStoryCount: 3, visibleTaskCount: 3 },
      },
      {
        name: 'hide triggered',
        filter: { ...DEFAULT_STORY_TAB_FILTER, hideTriggered: true },
        rows: ['story-active', 'story-done', 'story-empty'],
        summary: { visibleStoryCount: 3, visibleTaskCount: 1 },
      },
      {
        name: 'hide empty',
        filter: { ...DEFAULT_STORY_TAB_FILTER, hideEmpty: true },
        rows: ['story-active', 'story-done'],
        summary: { visibleStoryCount: 3, visibleTaskCount: 3 },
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
        testCase.name,
      ).toEqual(testCase.rows);
      expect(
        buildStoryTabSummary({ stories, items, filter: testCase.filter }),
        testCase.name,
      ).toMatchObject({
        ...testCase.summary,
        totalStoryCount: 4,
        totalTaskCount: 3,
      });
    }
  });

  it('matches V1 story dropping and badge rules in a table of edge cases', () => {
    const cases = [
      {
        name: 'hide triggered keeps a story whose open tasks are all triggered',
        stories: [story('triggered', 1)],
        items: [
          item('triggered-task', {
            storyOptionId: 'triggered',
            dependedIssueUrls: ['https://example.invalid/issue'],
          }),
        ],
        filter: { ...DEFAULT_STORY_TAB_FILTER, hideTriggered: true },
        expectedRows: [
          { storyOptionId: 'triggered', badgeCount: 0, items: [] },
        ],
      },
      {
        name: 'hide empty drops the triggered-only story after hide triggered',
        stories: [story('triggered', 1)],
        items: [
          item('triggered-task', {
            storyOptionId: 'triggered',
            dependedIssueUrls: ['https://example.invalid/issue'],
          }),
        ],
        filter: {
          ...DEFAULT_STORY_TAB_FILTER,
          hideTriggered: true,
          hideEmpty: true,
        },
        expectedRows: [],
      },
      {
        name: 'non-empty status selection drops filtered tasks but keeps empty stories',
        stories: [
          story('filtered', 1),
          story('empty', 2),
          story('matching', 3),
        ],
        items: [
          item('filtered-task', {
            storyOptionId: 'filtered',
            status: 'Todo',
          }),
          item('matching-task', {
            storyOptionId: 'matching',
            status: 'Done',
          }),
        ],
        filter: { ...DEFAULT_STORY_TAB_FILTER, selectedStatuses: ['Done'] },
        expectedRows: [
          { storyOptionId: 'empty', badgeCount: 0, items: [] },
          {
            storyOptionId: 'matching',
            badgeCount: 1,
            items: ['matching-task'],
          },
        ],
      },
      {
        name: 'empty status selection keeps all stories and counts every open task, Done included',
        stories: [story('tasks', 1), story('empty', 2)],
        items: [
          item('todo-task', { storyOptionId: 'tasks', status: 'Todo' }),
          item('done-task', { storyOptionId: 'tasks', status: 'Done' }),
        ],
        filter: { ...DEFAULT_STORY_TAB_FILTER, selectedStatuses: [] },
        expectedRows: [
          {
            storyOptionId: 'tasks',
            badgeCount: 2,
            items: ['todo-task', 'done-task'],
          },
          { storyOptionId: 'empty', badgeCount: 0, items: [] },
        ],
      },
    ];

    for (const testCase of cases) {
      const rows = buildStoryTabRows({
        stories: testCase.stories,
        items: testCase.items,
        filter: testCase.filter,
      });
      expect(
        rows.map((row) => ({
          storyOptionId: row.storyOptionId,
          badgeCount: row.badgeCount,
          items: row.items.map((value) => value.projectItemId),
        })),
        testCase.name,
      ).toEqual(testCase.expectedRows);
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
      visibleTaskCount: 2,
      totalTaskCount: 3,
    });
  });
});

describe('story task counts follow the V1 openItemCount and status selection rule', () => {
  const cases: {
    name: string;
    items: ProjectItem[];
    selectedStatuses: string[] | null;
    expected: {
      badgeCount: number;
      visibleTaskCount: number;
      totalTaskCount: number;
    };
  }[] = [
    {
      name: 'no status filter counts open tasks in every status, Done included',
      items: [
        item('todo', { status: 'Todo' }),
        item('done', { status: 'Done' }),
      ],
      selectedStatuses: null,
      expected: { badgeCount: 2, visibleTaskCount: 2, totalTaskCount: 2 },
    },
    {
      name: 'no status filter excludes closed tasks from the badge and the total',
      items: [
        item('todo', { status: 'Todo' }),
        item('closed-todo', { status: 'Todo', isClosed: true }),
        item('closed-done', { status: 'Done', isClosed: true }),
      ],
      selectedStatuses: null,
      expected: { badgeCount: 1, visibleTaskCount: 1, totalTaskCount: 1 },
    },
    {
      name: 'one selected status counts only tasks in that status, while the total stays every open task',
      items: [
        item('todo', { status: 'Todo' }),
        item('in-progress', { status: 'In Progress' }),
        item('done', { status: 'Done' }),
      ],
      selectedStatuses: ['In Progress'],
      expected: { badgeCount: 1, visibleTaskCount: 1, totalTaskCount: 3 },
    },
    {
      name: 'selected Done counts open Done tasks and closed tasks',
      items: [
        item('todo', { status: 'Todo' }),
        item('done', { status: 'Done' }),
        item('closed-todo', { status: 'Todo', isClosed: true }),
      ],
      selectedStatuses: ['Done'],
      expected: { badgeCount: 2, visibleTaskCount: 2, totalTaskCount: 2 },
    },
    {
      name: 'a closed task is not counted when a status other than Done is selected',
      items: [
        item('closed-done', { status: 'Done', isClosed: true }),
        item('todo', { status: 'Todo' }),
      ],
      selectedStatuses: ['Todo'],
      expected: { badgeCount: 1, visibleTaskCount: 1, totalTaskCount: 1 },
    },
    {
      name: 'a task without a story option is counted in no story',
      items: [
        item('no-story-todo', { storyOptionId: null, status: 'Todo' }),
        item('no-story-done', { storyOptionId: null, status: 'Done' }),
      ],
      selectedStatuses: null,
      expected: { badgeCount: 0, visibleTaskCount: 0, totalTaskCount: 0 },
    },
  ];

  it.each(cases)('$name', (testCase) => {
    const input = {
      stories: [story('story-a', 1)],
      items: testCase.items,
      filter: {
        ...DEFAULT_STORY_TAB_FILTER,
        selectedStatuses: testCase.selectedStatuses,
      },
    };
    const row = buildStoryTabRows(input).find(
      (value) => value.storyOptionId === 'story-a',
    );
    const summary = buildStoryTabSummary(input);

    expect({
      badgeCount: row?.badgeCount,
      visibleTaskCount: summary.visibleTaskCount,
      totalTaskCount: summary.totalTaskCount,
    }).toEqual(testCase.expected);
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
