import { describe, expect, it } from 'vitest';
import type { ProjectItem } from './ProjectItem';
import type { ProjectTabContext, ProjectTabName } from './ProjectTab';
import { isProjectItemInTab, selectProjectItemsForTab } from './ProjectTab';

const now = new Date('2026-12-24T10:00:00Z');
const context: ProjectTabContext = {
  assigneeLogin: 'owner',
  workflowBlockerStoryName: 'Important Story',
  stories: [
    {
      storyOptionId: 'story-1',
      name: 'Important Story',
      color: 'BLUE',
      description: '',
      order: 1,
    },
  ],
  now,
};

const item = (overrides: Partial<ProjectItem> = {}): ProjectItem => ({
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Task',
  status: 'Todo by human',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: ['owner'],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
  ...overrides,
});

describe('ProjectTab', () => {
  it('reproduces each V1 tab predicate, including label and reactivation rules', () => {
    const cases: Array<{
      tab: ProjectTabName;
      item: ProjectItem;
      expected: boolean;
      context?: ProjectTabContext;
    }> = [
      {
        tab: 'TodoByHuman',
        item: item({ status: 'Todo by human' }),
        expected: true,
      },
      { tab: 'TodoByHuman', item: item({ status: 'Todo' }), expected: true },
      {
        tab: 'TodoByHuman',
        item: item({
          status: 'Preparation',
          statusLabelTargetStatus: 'Todo',
          hasStatusLabelMismatch: true,
        }),
        expected: true,
      },
      {
        tab: 'TodoByHuman',
        item: item({ status: 'Awaiting Owner' }),
        expected: false,
      },
      { tab: 'TodoByHuman', item: item({ isClosed: true }), expected: false },
      {
        tab: 'TodoByHuman',
        item: item({ dependedIssueUrls: ['https://example.test/1'] }),
        expected: false,
      },
      {
        tab: 'AwaitingOwner',
        item: item({ status: 'awaiting owner' }),
        expected: true,
      },
      {
        tab: 'AwaitingOwner',
        item: item({ status: 'Awaiting Owner', nextActionHour: 23 }),
        expected: true,
      },
      {
        tab: 'AwaitingOwner',
        item: item({ status: 'Todo by human' }),
        expected: false,
      },
      {
        tab: 'AwaitingOwner',
        item: item({ assigneeLogins: ['other'] }),
        expected: false,
      },
      {
        tab: 'FailedPreparation',
        item: item({ status: 'Failed Preparation' }),
        expected: true,
      },
      {
        tab: 'FailedPreparation',
        item: item({ status: 'Failed Preparation', nextActionDate: now }),
        expected: false,
      },
      {
        tab: 'FailedPreparation',
        item: item({ status: 'failed preparation' }),
        expected: false,
      },
      {
        tab: 'WorkflowBlocker',
        item: item({
          storyOptionId: null,
          title: 'Blocked',
          status: 'Done',
        }),
        expected: false,
      },
      {
        tab: 'WorkflowBlocker',
        item: item({ status: 'Done', title: 'Important Story' }),
        expected: false,
      },
      {
        tab: 'WorkflowBlocker',
        item: item({ status: 'Done', storyOptionId: 'story-1' }),
        expected: true,
      },
      {
        tab: 'WorkflowBlocker',
        item: item({ status: 'Done', storyOptionId: 'story-1' }),
        expected: true,
        context: { ...context, workflowBlockerStoryName: 'important story' },
      },
      {
        tab: 'WorkflowBlocker',
        item: item({ isClosed: true, title: 'Important Story' }),
        expected: false,
      },
      {
        tab: 'Queued',
        item: item({ status: 'Awaiting Workspace' }),
        expected: true,
      },
      { tab: 'Queued', item: item({ status: 'Preparation' }), expected: true },
      {
        tab: 'Queued',
        item: item({
          status: 'Preparation',
          hasStatusLabelMismatch: true,
          statusLabelTargetStatus: 'Todo by human',
        }),
        expected: false,
      },
      {
        tab: 'Queued',
        item: item({
          status: 'Preparation',
          dependedIssueUrls: ['https://example.test/1'],
        }),
        expected: false,
      },
      {
        tab: 'Queued',
        item: item({
          status: 'Preparation',
          nextActionDate: new Date('2026-12-25T00:00:00Z'),
        }),
        expected: false,
      },
      {
        tab: 'Queued',
        item: item({ status: 'Preparation', nextActionHour: 11 }),
        expected: false,
      },
      {
        tab: 'Queued',
        item: item({ status: 'Preparation', nextActionHour: 10 }),
        expected: true,
      },
      {
        tab: 'Queued',
        item: item({ status: 'Preparation', isClosed: true }),
        expected: false,
      },
      {
        tab: 'Stories',
        item: item({ storyOptionId: 'story-1' }),
        expected: true,
      },
      { tab: 'Stories', item: item({ storyOptionId: null }), expected: false },
      {
        tab: 'Stories',
        item: item({ storyOptionId: 'story-1', isClosed: true }),
        expected: false,
      },
    ];
    for (const testCase of cases) {
      expect(
        isProjectItemInTab(
          testCase.tab,
          testCase.item,
          testCase.context ?? context,
        ),
      ).toBe(testCase.expected);
    }
  });

  it('selects matching items in the original order', () => {
    const items = [
      item({
        projectItemId: 'closed',
        isClosed: true,
        storyOptionId: 'story-1',
      }),
      item({ projectItemId: 'open', storyOptionId: 'story-1' }),
      item({ projectItemId: 'unassigned', storyOptionId: null }),
    ];
    expect(
      selectProjectItemsForTab('Stories', items, context).map(
        ({ projectItemId }) => projectItemId,
      ),
    ).toEqual(['open']);
  });
});
