import { describe, expect, it } from 'vitest';
import type { ProjectItem } from './ProjectItem';
import {
  buildProjectItemActionChanges,
  doesProjectItemActionAdvance,
  type ProjectItemAction,
  type ProjectItemActionChange,
  selectNextNonEmptyProjectTab,
  selectNextProjectItem,
} from './ProjectItemAction';
import type { ProjectTabContext, ProjectTabName } from './ProjectTab';

const now = new Date('2026-12-24T23:30:00Z');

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

const actionChanges = (
  action: ProjectItemAction,
  projectItem: ProjectItem = item(),
): ProjectItemActionChange[] =>
  buildProjectItemActionChanges(action, projectItem, now);

describe('ProjectItemAction', () => {
  it('builds UTC snooze changes from every preset', () => {
    const cases: Array<{
      action: ProjectItemAction;
      expected: ProjectItemActionChange[];
    }> = [
      {
        action: { type: 'Snooze', preset: '+1h' },
        expected: [
          {
            kind: 'SetNextActionDate',
            change: { field: 'nextActionHour', nextActionHour: 0 },
          },
          {
            kind: 'SetNextActionDate',
            change: {
              field: 'nextActionDate',
              nextActionDate: new Date('2026-12-25T00:00:00Z'),
            },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+3h' },
        expected: [
          {
            kind: 'SetNextActionDate',
            change: { field: 'nextActionHour', nextActionHour: 2 },
          },
          {
            kind: 'SetNextActionDate',
            change: {
              field: 'nextActionDate',
              nextActionDate: new Date('2026-12-25T00:00:00Z'),
            },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+6h' },
        expected: [
          {
            kind: 'SetNextActionDate',
            change: { field: 'nextActionHour', nextActionHour: 5 },
          },
          {
            kind: 'SetNextActionDate',
            change: {
              field: 'nextActionDate',
              nextActionDate: new Date('2026-12-25T00:00:00Z'),
            },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+1d' },
        expected: [
          {
            kind: 'SetNextActionDate',
            change: {
              field: 'nextActionDate',
              nextActionDate: new Date('2026-12-25T00:00:00Z'),
            },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+2d' },
        expected: [
          {
            kind: 'SetNextActionDate',
            change: {
              field: 'nextActionDate',
              nextActionDate: new Date('2026-12-26T00:00:00Z'),
            },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+3d' },
        expected: [
          {
            kind: 'SetNextActionDate',
            change: {
              field: 'nextActionDate',
              nextActionDate: new Date('2026-12-27T00:00:00Z'),
            },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+5d' },
        expected: [
          {
            kind: 'SetNextActionDate',
            change: {
              field: 'nextActionDate',
              nextActionDate: new Date('2026-12-29T00:00:00Z'),
            },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+1w' },
        expected: [
          {
            kind: 'SetNextActionDate',
            change: {
              field: 'nextActionDate',
              nextActionDate: new Date('2026-12-31T00:00:00Z'),
            },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+1mo' },
        expected: [
          {
            kind: 'SetNextActionDate',
            change: {
              field: 'nextActionDate',
              nextActionDate: new Date('2027-01-24T00:00:00Z'),
            },
          },
        ],
      },
    ];

    for (const testCase of cases) {
      expect(actionChanges(testCase.action)).toEqual(testCase.expected);
    }
  });

  it('clamps a monthly snooze to the last UTC day of the next month', () => {
    expect(
      buildProjectItemActionChanges(
        { type: 'Snooze', preset: '+1mo' },
        item(),
        new Date('2026-01-31T12:00:00Z'),
      ),
    ).toEqual([
      {
        kind: 'SetNextActionDate',
        change: {
          field: 'nextActionDate',
          nextActionDate: new Date('2026-02-28T00:00:00Z'),
        },
      },
    ]);
  });

  it('builds the non-snooze action changes', () => {
    const cases: Array<{
      action: ProjectItemAction;
      expected: ProjectItemActionChange[];
    }> = [
      {
        action: { type: 'SetStatus', statusName: 'Preparation' },
        expected: [
          {
            kind: 'SetStatus',
            change: { field: 'status', status: 'Preparation' },
          },
        ],
      },
      {
        action: { type: 'SetInTmuxByHuman' },
        expected: [
          {
            kind: 'SetInTmuxByHuman',
            change: { field: 'status', status: 'In Tmux by human' },
          },
        ],
      },
      {
        action: { type: 'SetStory', storyOptionId: 'story-1' },
        expected: [
          {
            kind: 'SetStory',
            change: { field: 'storyOptionId', storyOptionId: 'story-1' },
          },
        ],
      },
      {
        action: { type: 'SetStory', storyOptionId: null },
        expected: [
          {
            kind: 'SetStory',
            change: { field: 'storyOptionId', storyOptionId: null },
          },
        ],
      },
      {
        action: { type: 'Close' },
        expected: [
          { kind: 'Close', change: { field: 'isClosed', isClosed: true } },
        ],
      },
      {
        action: { type: 'OkAndAwaitingWorkspace' },
        expected: [
          {
            kind: 'OkAndAwaitingWorkspace',
            change: { field: 'status', status: 'Awaiting Workspace' },
          },
        ],
      },
      {
        action: { type: 'DeleteAllComments' },
        expected: [{ kind: 'DeleteAllComments', change: { field: 'none' } }],
      },
    ];

    for (const testCase of cases) {
      expect(actionChanges(testCase.action)).toEqual(testCase.expected);
    }
  });

  it('emits only changed reactivation trigger fields in order', () => {
    const date = new Date('2026-12-30T00:00:00Z');
    const cases: Array<{
      projectItem: ProjectItem;
      action: ProjectItemAction;
      expected: ProjectItemActionChange[];
    }> = [
      {
        projectItem: item(),
        action: {
          type: 'SaveReactivationTrigger',
          dependedIssueUrls: ['https://example.test/1'],
          nextActionDate: date,
          nextActionHour: 8,
        },
        expected: [
          {
            kind: 'SetDependedIssueUrl',
            change: {
              field: 'dependedIssueUrls',
              dependedIssueUrls: ['https://example.test/1'],
            },
          },
          {
            kind: 'SetNextActionDate',
            change: { field: 'nextActionDate', nextActionDate: date },
          },
          {
            kind: 'SetNextActionDate',
            change: { field: 'nextActionHour', nextActionHour: 8 },
          },
        ],
      },
      {
        projectItem: item({
          dependedIssueUrls: ['https://example.test/1'],
          nextActionDate: date,
          nextActionHour: 8,
        }),
        action: {
          type: 'SaveReactivationTrigger',
          dependedIssueUrls: ['https://example.test/2'],
          nextActionDate: date,
          nextActionHour: 9,
        },
        expected: [
          {
            kind: 'SetDependedIssueUrl',
            change: {
              field: 'dependedIssueUrls',
              dependedIssueUrls: ['https://example.test/2'],
            },
          },
          {
            kind: 'SetNextActionDate',
            change: { field: 'nextActionHour', nextActionHour: 9 },
          },
        ],
      },
      {
        projectItem: item({
          dependedIssueUrls: ['https://example.test/1'],
          nextActionDate: date,
          nextActionHour: 8,
        }),
        action: {
          type: 'SaveReactivationTrigger',
          dependedIssueUrls: ['https://example.test/1'],
          nextActionDate: date,
          nextActionHour: 8,
        },
        expected: [],
      },
      {
        projectItem: item({
          dependedIssueUrls: ['https://example.test/1'],
          nextActionDate: date,
          nextActionHour: 8,
        }),
        action: {
          type: 'SaveReactivationTrigger',
          dependedIssueUrls: [],
          nextActionDate: null,
          nextActionHour: null,
        },
        expected: [
          {
            kind: 'SetDependedIssueUrl',
            change: { field: 'dependedIssueUrls', dependedIssueUrls: [] },
          },
          {
            kind: 'SetNextActionDate',
            change: { field: 'nextActionDate', nextActionDate: null },
          },
          {
            kind: 'SetNextActionDate',
            change: { field: 'nextActionHour', nextActionHour: null },
          },
        ],
      },
    ];

    for (const testCase of cases) {
      expect(actionChanges(testCase.action, testCase.projectItem)).toEqual(
        testCase.expected,
      );
    }
  });

  it('determines which actions advance each tab', () => {
    const actions: ProjectItemAction[] = [
      { type: 'Snooze', preset: '+1h' },
      { type: 'SetStatus', statusName: 'Preparation' },
      { type: 'SetInTmuxByHuman' },
      { type: 'SetStory', storyOptionId: null },
      { type: 'Close' },
      { type: 'OkAndAwaitingWorkspace' },
      { type: 'DeleteAllComments' },
      {
        type: 'SaveReactivationTrigger',
        dependedIssueUrls: [],
        nextActionDate: null,
        nextActionHour: null,
      },
    ];
    const cases: Array<{
      action: ProjectItemAction;
      tab: ProjectTabName;
      expected: boolean;
    }> = [];
    const tabs: ProjectTabName[] = [
      'TodoByHuman',
      'AwaitingOwner',
      'FailedPreparation',
      'WorkflowBlocker',
      'Queued',
      'Stories',
    ];
    for (const action of actions) {
      for (const tab of tabs) {
        cases.push({
          action,
          tab,
          expected:
            action.type === 'DeleteAllComments' ||
            action.type === 'SaveReactivationTrigger'
              ? false
              : action.type !== 'Snooze' || tab === 'TodoByHuman',
        });
      }
    }
    for (const testCase of cases) {
      expect(doesProjectItemActionAdvance(testCase.action, testCase.tab)).toBe(
        testCase.expected,
      );
    }
  });

  it('selects the next surviving project item after the acted item', () => {
    const first = item({ projectItemId: 'first' });
    const acted = item({ projectItemId: 'acted' });
    const removed = item({ projectItemId: 'removed' });
    const next = item({ projectItemId: 'next' });
    const later = item({ projectItemId: 'later' });
    const cases: Array<{
      itemsBeforeAction: ProjectItem[];
      actedProjectItemId: string;
      itemsAfterAction: ProjectItem[];
      expected: ProjectItem | null;
    }> = [
      {
        itemsBeforeAction: [first, acted, next],
        actedProjectItemId: 'acted',
        itemsAfterAction: [first, next],
        expected: next,
      },
      {
        itemsBeforeAction: [first, acted, removed, later],
        actedProjectItemId: 'acted',
        itemsAfterAction: [first, later],
        expected: later,
      },
      {
        itemsBeforeAction: [first, acted],
        actedProjectItemId: 'acted',
        itemsAfterAction: [first],
        expected: null,
      },
      {
        itemsBeforeAction: [first],
        actedProjectItemId: 'missing',
        itemsAfterAction: [acted, next],
        expected: next,
      },
      {
        itemsBeforeAction: [first],
        actedProjectItemId: 'missing',
        itemsAfterAction: [acted],
        expected: null,
      },
    ];
    for (const testCase of cases) {
      expect(
        selectNextProjectItem(
          testCase.itemsBeforeAction,
          testCase.actedProjectItemId,
          testCase.itemsAfterAction,
        ),
      ).toBe(testCase.expected);
    }
  });

  it('selects the first non-empty later tab except Stories', () => {
    const context: ProjectTabContext = {
      assigneeLogin: 'owner',
      workflowBlockerStoryName: null,
      stories: [],
      now: new Date('2026-12-24T10:00:00Z'),
    };
    const todo = item({ projectItemId: 'todo', status: 'Todo by human' });
    const awaitingOwner = item({
      projectItemId: 'awaiting-owner',
      status: 'Awaiting Owner',
    });
    const queued = item({
      projectItemId: 'queued',
      status: 'Awaiting Workspace',
    });
    const cases: Array<{
      tab: ProjectTabName;
      items: ProjectItem[];
      expected: ProjectTabName | null;
    }> = [
      { tab: 'TodoByHuman', items: [awaitingOwner], expected: 'AwaitingOwner' },
      { tab: 'AwaitingOwner', items: [queued], expected: 'Queued' },
      {
        tab: 'Queued',
        items: [item({ storyOptionId: 'story-1' })],
        expected: null,
      },
      { tab: 'Stories', items: [todo], expected: null },
      { tab: 'TodoByHuman', items: [todo], expected: null },
    ];
    for (const testCase of cases) {
      expect(
        selectNextNonEmptyProjectTab(testCase.tab, testCase.items, context),
      ).toBe(testCase.expected);
    }
  });
});
