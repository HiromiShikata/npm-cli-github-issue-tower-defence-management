import { describe, expect, it } from 'vitest';
import type { PendingOperation } from './PendingOperation';
import type { ProjectItem } from './ProjectItem';
import {
  buildProjectItemActionChanges,
  doesProjectItemActionAdvance,
  type ProjectItemAction,
  type ProjectItemActionChange,
  selectNextNonEmptyProjectTab,
  selectNextProjectItem,
} from './ProjectItemAction';
import { overlayProjectItemWithPendingOperations } from './ProjectItemOverlay';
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

const applyAction = (action: ProjectItemAction): ProjectItem => {
  const pendingOperations = actionChanges(action).map(
    (actionChange, index): PendingOperation => {
      if ('value' in actionChange) {
        return {
          operationId: `${action.type}-${index}`,
          kind: actionChange.kind,
          projectItemId: 'item-1',
          value: actionChange.value,
          state: 'Queued',
          attemptCount: 0,
          rejectionReason: null,
          createdAt: now,
        } as PendingOperation;
      }
      return {
        operationId: `${action.type}-${index}`,
        kind: actionChange.kind,
        projectItemId: 'item-1',
        change: actionChange.change,
        state: 'Queued',
        attemptCount: 0,
        rejectionReason: null,
        createdAt: now,
      } as PendingOperation;
    },
  );
  return overlayProjectItemWithPendingOperations(item(), pendingOperations);
};

describe('ProjectItemAction', () => {
  it('keeps each action effect on the project item while its operation representation changes', () => {
    const cases: Array<{
      action: ProjectItemAction;
      expected: ProjectItem;
    }> = [
      {
        action: { type: 'Snooze', preset: '+1h' },
        expected: {
          ...item(),
          nextActionHour: 0,
          nextActionDate: new Date('2026-12-25T00:00:00Z'),
        },
      },
      {
        action: { type: 'Snooze', preset: '+1d' },
        expected: {
          ...item(),
          nextActionDate: new Date('2026-12-25T00:00:00Z'),
        },
      },
      {
        action: { type: 'SetStatus', statusName: 'Preparation' },
        expected: { ...item(), status: 'Preparation' },
      },
      {
        action: { type: 'SetInTmuxByHuman' },
        expected: { ...item(), status: 'In Tmux by human' },
      },
      {
        action: { type: 'SetStory', storyOptionId: 'story-2' },
        expected: { ...item(), storyOptionId: 'story-2' },
      },
      {
        action: { type: 'Close' },
        expected: { ...item(), isClosed: true },
      },
      {
        action: { type: 'OkAndAwaitingWorkspace' },
        expected: { ...item(), status: 'Awaiting Workspace' },
      },
      {
        action: { type: 'DeleteAllComments' },
        expected: item(),
      },
      {
        action: { type: 'Unnecessary' },
        expected: item(),
      },
      {
        action: {
          type: 'SaveReactivationTrigger',
          dependedIssueUrls: ['https://example.test/2'],
          nextActionDate: new Date('2026-12-30T00:00:00Z'),
          nextActionHour: 8,
        },
        expected: {
          ...item(),
          dependedIssueUrls: ['https://example.test/2'],
          nextActionDate: new Date('2026-12-30T00:00:00Z'),
          nextActionHour: 8,
        },
      },
    ];

    for (const testCase of cases) {
      expect(applyAction(testCase.action)).toEqual(testCase.expected);
    }
  });

  it('builds UTC snooze changes from every preset', () => {
    const cases: Array<{
      action: ProjectItemAction;
      expected: unknown;
    }> = [
      {
        action: { type: 'Snooze', preset: '+1h' },
        expected: [
          {
            kind: 'NextActionHour',
            value: { nextActionHour: 0 },
          },
          {
            kind: 'NextActionDate',
            value: { nextActionDate: '2026-12-25' },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+3h' },
        expected: [
          {
            kind: 'NextActionHour',
            value: { nextActionHour: 2 },
          },
          {
            kind: 'NextActionDate',
            value: { nextActionDate: '2026-12-25' },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+6h' },
        expected: [
          {
            kind: 'NextActionHour',
            value: { nextActionHour: 5 },
          },
          {
            kind: 'NextActionDate',
            value: { nextActionDate: '2026-12-25' },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+1d' },
        expected: [
          {
            kind: 'NextActionDate',
            value: { nextActionDate: '2026-12-25' },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+2d' },
        expected: [
          {
            kind: 'NextActionDate',
            value: { nextActionDate: '2026-12-26' },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+3d' },
        expected: [
          {
            kind: 'NextActionDate',
            value: { nextActionDate: '2026-12-27' },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+5d' },
        expected: [
          {
            kind: 'NextActionDate',
            value: { nextActionDate: '2026-12-29' },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+1w' },
        expected: [
          {
            kind: 'NextActionDate',
            value: { nextActionDate: '2026-12-31' },
          },
        ],
      },
      {
        action: { type: 'Snooze', preset: '+1mo' },
        expected: [
          {
            kind: 'NextActionDate',
            value: { nextActionDate: '2027-01-24' },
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
        kind: 'NextActionDate',
        value: { nextActionDate: '2026-02-28' },
      },
    ]);
  });

  it('builds the non-snooze action changes', () => {
    const cases: Array<{
      action: ProjectItemAction;
      expected: unknown;
    }> = [
      {
        action: { type: 'SetStatus', statusName: 'Preparation' },
        expected: [
          {
            kind: 'Status',
            value: { statusName: 'Preparation', commentBody: null },
          },
        ],
      },
      {
        action: { type: 'SetInTmuxByHuman' },
        expected: [
          {
            kind: 'InTmuxByHuman',
            value: {},
          },
        ],
      },
      {
        action: { type: 'SetStory', storyOptionId: 'story-1' },
        expected: [
          {
            kind: 'Story',
            value: { storyOptionId: 'story-1' },
          },
        ],
      },
      {
        action: { type: 'SetStory', storyOptionId: null },
        expected: [
          {
            kind: 'Story',
            value: { storyOptionId: null },
          },
        ],
      },
      {
        action: { type: 'Close' },
        expected: [{ kind: 'Close', value: { isClosed: true } }],
      },
      {
        action: { type: 'OkAndAwaitingWorkspace' },
        expected: [
          {
            kind: 'Status',
            value: {
              statusName: 'Awaiting Workspace',
              commentBody: 'ok',
            },
          },
        ],
      },
      {
        action: { type: 'DeleteAllComments' },
        expected: [{ kind: 'DeleteAllComments', value: {} }],
      },
      {
        action: { type: 'Unnecessary' },
        expected: [
          {
            kind: 'Triage',
            value: {
              triageAction: 'unnecessary',
              commentBody: 'This pull request is unnecessary.',
            },
          },
        ],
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
      expected: unknown;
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
            kind: 'DependedIssue',
            value: {
              dependedIssueUrls: ['https://example.test/1'],
              replaceExisting: true,
            },
          },
          {
            kind: 'NextActionDate',
            value: { nextActionDate: date.toISOString().slice(0, 10) },
          },
          {
            kind: 'NextActionHour',
            value: { nextActionHour: 8 },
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
            kind: 'DependedIssue',
            value: {
              dependedIssueUrls: ['https://example.test/2'],
              replaceExisting: true,
            },
          },
          {
            kind: 'NextActionHour',
            value: { nextActionHour: 9 },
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
            kind: 'DependedIssue',
            value: { dependedIssueUrls: [], replaceExisting: true },
          },
          {
            kind: 'NextActionDate',
            value: { nextActionDate: null },
          },
          {
            kind: 'NextActionHour',
            value: { nextActionHour: null },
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
      { type: 'Unnecessary' },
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

describe('remaining item-detail actions', () => {
  it('builds the operation changes for each remaining action', () => {
    const cases: Array<{
      action: ProjectItemAction;
      expected: unknown;
    }> = [
      {
        action: { type: 'Comment', body: 'comment body' },
        expected: [{ kind: 'Comment', value: { commentBody: 'comment body' } }],
      },
      {
        action: {
          type: 'CommentAndAwaitingWorkspace',
          body: 'workspace body',
        },
        expected: [
          {
            kind: 'Status',
            value: {
              statusName: 'Awaiting Workspace',
              commentBody: 'workspace body',
            },
          },
        ],
      },
      {
        action: { type: 'CommentAndClose', body: 'close body' },
        expected: [
          { kind: 'Comment', value: { commentBody: 'close body' } },
          { kind: 'Close', value: { isClosed: true } },
        ],
      },
      {
        action: { type: 'ConfirmedAndClose' },
        expected: [
          { kind: 'Comment', value: { commentBody: 'confirmed' } },
          { kind: 'Close', value: { isClosed: true } },
        ],
      },
      {
        action: { type: 'CloseNotPlanned' },
        expected: [
          {
            kind: 'Close',
            value: { isClosed: true, closeReason: 'notPlanned' },
          },
        ],
      },
      {
        action: { type: 'SetAgent', agentName: 'agent-name' },
        expected: [{ kind: 'Agent', value: { agentOptionId: 'agent-name' } }],
      },
      {
        action: { type: 'SetAgent', agentName: null },
        expected: [{ kind: 'Agent', value: { agentOptionId: null } }],
      },
      {
        action: { type: 'ApproveAndMerge' },
        expected: [
          {
            kind: 'Review',
            value: { reviewAction: 'approveAndMerge', commentBody: null },
          },
        ],
      },
      {
        action: { type: 'TotallyWrong' },
        expected: [
          { kind: 'Comment', value: { commentBody: 'totally wrong' } },
          { kind: 'Close', value: { isClosed: true } },
        ],
      },
    ];

    for (const testCase of cases) {
      expect(actionChanges(testCase.action)).toEqual(testCase.expected);
    }
  });

  it('builds the required non-comment changes with an empty body', () => {
    expect(actionChanges({ type: 'Comment', body: ' \t\n' })).toEqual([]);
    expect(
      actionChanges({ type: 'CommentAndAwaitingWorkspace', body: ' \t\n' }),
    ).toEqual([
      {
        kind: 'Status',
        value: { statusName: 'Awaiting Workspace', commentBody: null },
      },
    ]);
    expect(actionChanges({ type: 'CommentAndClose', body: ' \t\n' })).toEqual([
      { kind: 'Close', value: { isClosed: true } },
    ]);
  });

  it('advances for every remaining action except Comment', () => {
    const cases: Array<{ action: ProjectItemAction; expected: boolean }> = [
      { action: { type: 'Comment', body: 'comment' }, expected: false },
      {
        action: { type: 'CommentAndAwaitingWorkspace', body: 'workspace' },
        expected: true,
      },
      { action: { type: 'CommentAndClose', body: 'close' }, expected: true },
      { action: { type: 'ConfirmedAndClose' }, expected: true },
      { action: { type: 'CloseNotPlanned' }, expected: true },
      { action: { type: 'SetAgent', agentName: null }, expected: true },
      { action: { type: 'ApproveAndMerge' }, expected: true },
      { action: { type: 'TotallyWrong' }, expected: true },
    ];

    for (const testCase of cases) {
      expect(doesProjectItemActionAdvance(testCase.action, 'TodoByHuman')).toBe(
        testCase.expected,
      );
    }
  });
});
