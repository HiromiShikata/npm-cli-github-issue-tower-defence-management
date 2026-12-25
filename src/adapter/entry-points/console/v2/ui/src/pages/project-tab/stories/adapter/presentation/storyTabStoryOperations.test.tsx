import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import type { StoryTabRow, StoryTabSummary } from '../../domain/storyTabRows';
import { StoryTabList } from './StoryTabList';

const row = (overrides: Partial<StoryTabRow> = {}): StoryTabRow => ({
  storyOptionId: 'story-a',
  name: 'Planning',
  color: 'BLUE',
  description: 'Release planning',
  badgeCount: 1,
  items: [],
  ...overrides,
});

const summary: StoryTabSummary = {
  visibleStoryCount: 2,
  totalStoryCount: 2,
  visibleTaskCount: 1,
  totalTaskCount: 1,
};

const item: ProjectItem = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Release checklist',
  status: 'Todo',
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
};

const renderStories = (
  rows: StoryTabRow[] = [row()],
  options: Record<string, unknown> = {},
) =>
  renderToStaticMarkup(
    createElement(StoryTabList, {
      rows,
      summary,
      expandedStoryIds: ['story-a'],
      onToggleStory: () => undefined,
      ...options,
    }),
  );

describe('StoryTabList story-level operations', () => {
  it('renders controls for adding, renaming, recolouring, describing, reordering, deleting, and sorting stories', () => {
    const markup = renderStories([
      row(),
      row({ storyOptionId: 'story-b', name: 'Delivery', color: 'RED' }),
    ]);

    for (const label of [
      'Add story',
      'Rename',
      'Change color',
      'Edit description',
      'Move up',
      'Move down',
      'Delete story',
      'Sort by color',
      '+ Add task',
    ]) {
      expect(markup, label).toContain(label);
    }
  });

  it('renders the agent option id and name for every task-row agent option in order', () => {
    const markup = renderStories([row({ items: [item] })], {
      agentOptions: [
        { agentOptionId: 'agent-a', name: 'Agent A' },
        { agentOptionId: 'agent-b', name: 'Agent B' },
      ],
    });

    const first = markup.indexOf('Agent A');
    const second = markup.indexOf('Agent B');
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    expect(markup).toContain('value="agent-a"');
    expect(markup).toContain('value="agent-b"');
  });
});
