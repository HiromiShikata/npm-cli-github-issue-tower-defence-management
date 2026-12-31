import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import type {
  buildStoryTabSummary,
  StoryTabRow,
} from '../../domain/storyTabRows';
import { StoryTabList, StoryTabRowView, StoryTabSummary } from './StoryTabList';

type StoryTabSummaryValue = ReturnType<typeof buildStoryTabSummary>;

const item = (
  projectItemId: string,
  title: string,
  overrides: Partial<ProjectItem> = {},
): ProjectItem => ({
  projectItemId,
  kind: 'Issue',
  number: 1,
  title,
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

const row = (overrides: Partial<StoryTabRow> = {}): StoryTabRow => ({
  storyOptionId: 'story-a',
  name: 'Alpha Story',
  color: 'BLUE',
  description: 'Alpha description',
  badgeCount: 0,
  items: [],
  ...overrides,
});

describe('StoryTabSummary', () => {
  it('renders the visible and total story and task counts as text', () => {
    const cases: { summary: StoryTabSummaryValue; expected: string[] }[] = [
      {
        summary: {
          visibleStoryCount: 2,
          totalStoryCount: 3,
          visibleTaskCount: 4,
          totalTaskCount: 7,
        },
        expected: ['Stories 2 / 3', 'Tasks 4 / 7'],
      },
      {
        summary: {
          visibleStoryCount: 0,
          totalStoryCount: 0,
          visibleTaskCount: 0,
          totalTaskCount: 0,
        },
        expected: ['Stories 0 / 0', 'Tasks 0 / 0'],
      },
    ];

    for (const testCase of cases) {
      const markup = renderToStaticMarkup(
        createElement(StoryTabSummary, { summary: testCase.summary }),
      );
      const text = markup;
      for (const expectedText of testCase.expected) {
        expect(text, expectedText).toContain(expectedText);
      }
    }
  });
});

describe('StoryTabRowView', () => {
  it('renders the story name and the badge count as text', () => {
    const markup = renderToStaticMarkup(
      createElement(StoryTabRowView, {
        row: row({ name: 'Gamma Story', badgeCount: 12 }),
        isExpanded: false,
        onToggle: () => undefined,
      }),
    );
    const text = markup;

    expect(text).toContain('Gamma Story');
    expect(text).toContain('12');
  });

  it('renders the description when it is non-empty and omits it when it is empty', () => {
    const sentinel = 'Sentinel description text 9d1f';
    const cases: { description: string; isRendered: boolean }[] = [
      { description: sentinel, isRendered: true },
      { description: '', isRendered: false },
    ];

    for (const testCase of cases) {
      const markup = renderToStaticMarkup(
        createElement(StoryTabRowView, {
          row: row({ description: testCase.description }),
          isExpanded: false,
          onToggle: () => undefined,
        }),
      );
      expect(markup.includes(sentinel), testCase.description).toBe(
        testCase.isRendered,
      );
    }
  });

  it('labels the toggle button Show tasks when collapsed and Hide tasks when expanded', () => {
    const cases: {
      isExpanded: boolean;
      expectedLabel: string;
      otherLabel: string;
    }[] = [
      {
        isExpanded: false,
        expectedLabel: 'Show tasks',
        otherLabel: 'Hide tasks',
      },
      {
        isExpanded: true,
        expectedLabel: 'Hide tasks',
        otherLabel: 'Show tasks',
      },
    ];

    for (const testCase of cases) {
      const markup = renderToStaticMarkup(
        createElement(StoryTabRowView, {
          row: row({
            items: [item('item-1', 'Task one title')],
            badgeCount: 1,
          }),
          isExpanded: testCase.isExpanded,
          onToggle: () => undefined,
        }),
      );
      expect(markup, testCase.expectedLabel).toMatch(
        new RegExp(`<button[^>]*aria-label="${testCase.expectedLabel}"`),
      );
      expect(markup, testCase.otherLabel).not.toContain(
        `aria-label="${testCase.otherLabel}"`,
      );
    }
  });

  it('renders every item title of the row when expanded', () => {
    const markup = renderToStaticMarkup(
      createElement(StoryTabRowView, {
        row: row({
          items: [
            item('item-1', 'Expanded task first'),
            item('item-2', 'Expanded task second'),
          ],
          badgeCount: 2,
        }),
        isExpanded: true,
        onToggle: () => undefined,
      }),
    );
    const text = markup;

    expect(text).toContain('Expanded task first');
    expect(text).toContain('Expanded task second');
  });

  it('does not render any item title of the row when collapsed', () => {
    const markup = renderToStaticMarkup(
      createElement(StoryTabRowView, {
        row: row({
          items: [
            item('item-1', 'Collapsed task first'),
            item('item-2', 'Collapsed task second'),
          ],
          badgeCount: 2,
        }),
        isExpanded: false,
        onToggle: () => undefined,
      }),
    );

    expect(markup).not.toContain('Collapsed task first');
    expect(markup).not.toContain('Collapsed task second');
  });
});

describe('StoryTabList', () => {
  it('renders the rows in the order given', () => {
    const rows = [
      row({ storyOptionId: 'story-z', name: 'Zulu Row Name' }),
      row({ storyOptionId: 'story-m', name: 'Mike Row Name' }),
      row({ storyOptionId: 'story-b', name: 'Bravo Row Name' }),
    ];

    const markup = renderToStaticMarkup(
      createElement(StoryTabList, {
        rows,
        summary: {
          visibleStoryCount: 3,
          totalStoryCount: 3,
          visibleTaskCount: 0,
          totalTaskCount: 0,
        },
        expandedStoryIds: [],
        onToggleStory: () => undefined,
      }),
    );

    const indexes = rows.map((value) => markup.indexOf(value.name));
    for (const index of indexes) {
      expect(index).toBeGreaterThanOrEqual(0);
    }
    expect(indexes).toEqual([...indexes].sort((left, right) => left - right));
  });
});

describe('StoryTabList controls', () => {
  it('selects the V1 placeholder when a task value is null or unavailable', () => {
    const cases: {
      field: 'story' | 'status' | 'nextActionHour' | 'agent';
      ariaLabel: string;
      placeholder: string;
      task: ProjectItem;
      stories?: { storyOptionId: string; name: string }[];
      statuses?: string[];
      agents?: string[];
      placeholderDisabled?: boolean;
    }[] = [
      {
        field: 'story',
        ariaLabel: 'Set story',
        placeholder: '— story —',
        task: item('story-null', 'Story null', { storyOptionId: null }),
        stories: [{ storyOptionId: 'story-a', name: 'Alpha Story' }],
        placeholderDisabled: false,
      },
      {
        field: 'story',
        ariaLabel: 'Set story',
        placeholder: '— story —',
        task: item('story-unavailable', 'Story unavailable', {
          storyOptionId: 'story-missing',
        }),
        stories: [{ storyOptionId: 'story-a', name: 'Alpha Story' }],
        placeholderDisabled: true,
      },
      {
        field: 'status',
        ariaLabel: 'Set status',
        placeholder: '— status —',
        task: item('status-null', 'Status null', { status: null }),
        statuses: ['Todo', 'Done'],
        placeholderDisabled: false,
      },
      {
        field: 'status',
        ariaLabel: 'Set status',
        placeholder: '— status —',
        task: item('status-unavailable', 'Status unavailable', {
          status: 'Missing status',
        }),
        statuses: ['Todo', 'Done'],
        placeholderDisabled: true,
      },
      {
        field: 'nextActionHour',
        ariaLabel: 'Set next action hour',
        placeholder: '— hour —',
        task: item('hour-null', 'Hour null', { nextActionHour: null }),
        placeholderDisabled: false,
      },
      {
        field: 'nextActionHour',
        ariaLabel: 'Set next action hour',
        placeholder: '— hour —',
        task: item('hour-unavailable', 'Hour unavailable', {
          nextActionHour: 24,
        }),
        placeholderDisabled: true,
      },
      {
        field: 'agent',
        ariaLabel: 'Set agent',
        placeholder: '— agent —',
        task: item('agent-null', 'Agent null', { agent: null }),
        agents: ['Agent A'],
        placeholderDisabled: false,
      },
      {
        field: 'agent',
        ariaLabel: 'Set agent',
        placeholder: '— agent —',
        task: item('agent-unavailable', 'Agent unavailable', {
          agent: 'Missing agent',
        }),
        agents: ['Agent A'],
        placeholderDisabled: true,
      },
    ];

    for (const testCase of cases) {
      const markup = renderToStaticMarkup(
        createElement(StoryTabRowView, {
          row: row({ items: [testCase.task], badgeCount: 1 }),
          isExpanded: true,
          shownRowFields: [testCase.field],
          statusOptionNames: testCase.statuses ?? [],
          agentNames: testCase.agents ?? [],
          storyOptions: testCase.stories ?? [],
          onToggle: () => undefined,
        }),
      );

      const selectMarkup = markup.match(
        new RegExp(
          `<select[^>]*aria-label="${testCase.ariaLabel}"[^>]*>[\\s\\S]*?</select>`,
        ),
      );
      expect(selectMarkup?.[0]).toContain(
        `<option value=""${testCase.placeholderDisabled ? ' disabled=""' : ''} selected="">${testCase.placeholder}</option>`,
      );
    }
  });

  it('does not allow clearing a recorded task value with its placeholder', () => {
    const cases: {
      field: 'story' | 'status' | 'nextActionHour' | 'agent';
      ariaLabel: string;
      task: ProjectItem;
      stories?: { storyOptionId: string; name: string }[];
      statuses?: string[];
      agents?: string[];
    }[] = [
      {
        field: 'story',
        ariaLabel: 'Set story',
        task: item('story-set', 'Story set'),
        stories: [{ storyOptionId: 'story-a', name: 'Alpha Story' }],
      },
      {
        field: 'status',
        ariaLabel: 'Set status',
        task: item('status-set', 'Status set'),
        statuses: ['In Progress'],
      },
      {
        field: 'nextActionHour',
        ariaLabel: 'Set next action hour',
        task: item('hour-set', 'Hour set', { nextActionHour: 9 }),
      },
      {
        field: 'agent',
        ariaLabel: 'Set agent',
        task: item('agent-set', 'Agent set', { agent: 'Agent A' }),
        agents: ['Agent A'],
      },
    ];

    for (const testCase of cases) {
      const markup = renderToStaticMarkup(
        createElement(StoryTabRowView, {
          row: row({ items: [testCase.task], badgeCount: 1 }),
          isExpanded: true,
          shownRowFields: [testCase.field],
          statusOptionNames: testCase.statuses ?? [],
          agentNames: testCase.agents ?? [],
          storyOptions: testCase.stories ?? [],
          onToggle: () => undefined,
        }),
      );
      const selectMarkup = markup.match(
        new RegExp(
          `<select[^>]*aria-label="${testCase.ariaLabel}"[^>]*>[\\s\\S]*?</select>`,
        ),
      );
      expect(selectMarkup?.[0], testCase.field).toContain(
        '<option value="" disabled="">',
      );
    }
  });

  it('renders the V1-compatible search, filters, row fields, and task controls', () => {
    const markup = renderToStaticMarkup(
      createElement(StoryTabList, {
        rows: [row({ items: [item('item-1', 'Task')], badgeCount: 1 })],
        summary: {
          visibleStoryCount: 1,
          totalStoryCount: 1,
          visibleTaskCount: 1,
          totalTaskCount: 1,
        },
        filter: {
          searchQuery: '',
          selectedStatuses: null,
          hideArchived: true,
          hideTriggered: false,
          hideEmpty: false,
        },
        shownRowFields: ['story', 'status'],
        statusOptionNames: ['Todo', 'Done'],
        agentNames: [],
        storyOptions: [{ storyOptionId: 'story-a', name: 'Alpha Story' }],
        expandedStoryIds: ['story-a'],
        now: new Date('2026-12-24T00:00:00Z'),
        onToggleStory: () => undefined,
        onFilterChange: () => undefined,
        onShownRowFieldsChange: () => undefined,
        onTaskChange: () => undefined,
        onOpenItem: () => undefined,
      }),
    );
    const labels = [
      'ストーリーとタスクを検索',
      '検索をクリア',
      'Status',
      'Clear',
      'Display items',
      'Story',
      'Status',
      'Depended Issue URL',
      'Next Action Date',
      'Next Action Hour',
      'Agent',
      'Hide archived',
      'Hide triggered',
      'Hide empty',
      'Hide tasks',
      'Set story',
      'Set status',
      'Set depended issue URL',
      'Set next action date',
      'Clear next action date',
      'Set next action hour',
      'Set agent',
    ];
    for (const label of labels) expect(markup).toContain(label);
    expect(markup.indexOf('Tasks 1 / 1')).toBeLessThan(
      markup.indexOf('Stories 1 / 1'),
    );
  });
});
