import { describe, expect, it } from 'vitest';
import type {
  PendingOperation,
  PendingOperationKind,
  ProjectItemFieldChange,
} from './PendingOperation';
import { PENDING_OPERATION_KINDS } from './PendingOperation';
import type { ProjectItem } from './ProjectItem';
import {
  applyProjectItemFieldChange,
  overlayProjectItemWithPendingOperations,
} from './ProjectItemOverlay';

const item: ProjectItem = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 10,
  title: 'Task',
  status: 'Todo by human',
  storyOptionId: 'story-1',
  agent: 'agent-a',
  nextActionDate: new Date('2026-12-25T00:00:00Z'),
  nextActionHour: 9,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: ['owner'],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};

const operation = (
  operationId: string,
  change: ProjectItemFieldChange,
  state: PendingOperation['state'] = 'Queued',
  kind: PendingOperationKind = 'SetStatus',
  projectItemId = 'item-1',
): PendingOperation => ({
  operationId,
  kind,
  projectItemId,
  change,
  state,
  attemptCount: 0,
  rejectionReason: null,
  createdAt: new Date('2026-12-24T00:00:00Z'),
});

const valueOperation = (
  operationId: string,
  kind: PendingOperationKind,
  value: Extract<PendingOperation, { value: unknown }>['value'],
  state: PendingOperation['state'] = 'Queued',
): PendingOperation => ({
  operationId,
  kind,
  projectItemId: 'item-1',
  value,
  state,
  attemptCount: 0,
  rejectionReason: null,
  createdAt: new Date('2026-12-24T00:00:00Z'),
});

describe('ProjectItemOverlay', () => {
  it('applies each supported field change without changing unrelated fields', () => {
    const cases: Array<{
      change: ProjectItemFieldChange;
      expected: ProjectItem;
    }> = [
      {
        change: { field: 'status', status: 'Awaiting Owner' },
        expected: { ...item, status: 'Awaiting Owner' },
      },
      {
        change: { field: 'storyOptionId', storyOptionId: null },
        expected: { ...item, storyOptionId: null },
      },
      {
        change: { field: 'agent', agent: null },
        expected: { ...item, agent: null },
      },
      {
        change: { field: 'nextActionDate', nextActionDate: null },
        expected: { ...item, nextActionDate: null },
      },
      {
        change: { field: 'nextActionHour', nextActionHour: null },
        expected: { ...item, nextActionHour: null },
      },
      {
        change: { field: 'isClosed', isClosed: true },
        expected: { ...item, isClosed: true },
      },
    ];
    for (const testCase of cases) {
      expect(applyProjectItemFieldChange(item, testCase.change)).toEqual(
        testCase.expected,
      );
    }
  });

  it('overlays only queued and sending operations in order', () => {
    const cases: Array<{
      state: PendingOperation['state'];
      expected: ProjectItem;
    }> = [
      {
        state: 'Queued',
        expected: {
          ...item,
          status: 'Awaiting Owner',
          agent: 'agent-b',
        },
      },
      {
        state: 'Sending',
        expected: {
          ...item,
          status: 'Awaiting Owner',
          agent: 'agent-b',
        },
      },
      {
        state: 'Rejected',
        expected: { ...item, status: 'Awaiting Owner' },
      },
    ];
    for (const testCase of cases) {
      const pending = [
        operation(
          'one',
          { field: 'status', status: 'Preparation' },
          testCase.state,
        ),
        operation(
          'other-item',
          { field: 'status', status: 'Ignored' },
          'Queued',
          'SetStatus',
          'other-item',
        ),
        operation(
          'two',
          { field: 'status', status: 'Awaiting Owner' },
          'Sending',
        ),
        operation(
          'state-under-test',
          { field: 'agent', agent: 'agent-b' },
          testCase.state,
        ),
      ];
      expect(overlayProjectItemWithPendingOperations(item, pending)).toEqual(
        testCase.expected,
      );
    }
  });

  it('applies a queued depended issue URL list', () => {
    const dependedIssueUrls = [
      'https://example.test/1',
      'https://example.test/2',
    ];
    expect(
      overlayProjectItemWithPendingOperations(item, [
        operation(
          'depended-issue-url',
          { field: 'dependedIssueUrls', dependedIssueUrls },
          'Queued',
          'SetDependedIssueUrl',
        ),
      ]),
    ).toEqual({ ...item, dependedIssueUrls });
  });

  it('constructs an operation for every kind with its matching change', () => {
    const cases: Array<{
      kind: PendingOperationKind;
      change: ProjectItemFieldChange;
    }> = [
      { kind: 'Review', change: { field: 'none' } },
      {
        kind: 'SetNextActionDate',
        change: { field: 'nextActionDate', nextActionDate: null },
      },
      {
        kind: 'SetStory',
        change: { field: 'storyOptionId', storyOptionId: null },
      },
      { kind: 'SetAgent', change: { field: 'agent', agent: null } },
      { kind: 'SetStatus', change: { field: 'status', status: 'Preparation' } },
      {
        kind: 'SetInTmuxByHuman',
        change: { field: 'status', status: 'In Tmux by human' },
      },
      { kind: 'Close', change: { field: 'isClosed', isClosed: true } },
      {
        kind: 'OkAndAwaitingWorkspace',
        change: { field: 'status', status: 'Awaiting Workspace' },
      },
      { kind: 'DeleteAllComments', change: { field: 'none' } },
      {
        kind: 'DeleteStory',
        change: { field: 'storyOptionId', storyOptionId: null },
      },
      {
        kind: 'SetDependedIssueUrl',
        change: { field: 'dependedIssueUrls', dependedIssueUrls: [] },
      },
    ];
    const operations = cases.map(({ kind, change }) =>
      operation(kind, change, 'Queued', kind),
    );
    expect(operations.map(({ kind }) => kind)).toEqual(PENDING_OPERATION_KINDS);
    expect(operations.map(({ kind, change }) => ({ kind, change }))).toEqual(
      cases,
    );
  });

  it('leaves the item unchanged for operations with no ProjectItem field effect', () => {
    const cases: PendingOperationKind[] = ['Review', 'DeleteAllComments'];
    for (const kind of cases) {
      expect(
        overlayProjectItemWithPendingOperations(item, [
          operation(kind, { field: 'none' }, 'Queued', kind),
        ]),
      ).toEqual(item);
    }
  });

  it('returns an equivalent item and does not mutate the server item', () => {
    const before = structuredClone(item);
    const result = overlayProjectItemWithPendingOperations(item, []);
    expect(result).toEqual(item);
    expect(item).toEqual(before);
  });

  it('overlays value-carrying field operations', () => {
    const cases: Array<{
      operation: PendingOperation;
      expected: ProjectItem;
    }> = [
      {
        operation: valueOperation('status', 'Status', {
          statusName: 'X',
          commentBody: null,
        }),
        expected: { ...item, status: 'X' },
      },
      {
        operation: valueOperation('status-comment', 'Status', {
          statusName: 'X',
          commentBody: 'comment',
        }),
        expected: { ...item, status: 'X' },
      },
      {
        operation: valueOperation('story', 'Story', { storyOptionId: 's1' }),
        expected: { ...item, storyOptionId: 's1' },
      },
      {
        operation: valueOperation('delete-story', 'DeleteStory', {
          storyOptionId: 's1',
        }),
        expected: { ...item, storyOptionId: null },
      },
      {
        operation: valueOperation('agent', 'Agent', { agentOptionId: 'a1' }),
        expected: { ...item, agent: 'a1' },
      },
      {
        operation: valueOperation('next-action-date', 'NextActionDate', {
          nextActionDate: '2026-12-30',
        }),
        expected: {
          ...item,
          nextActionDate: new Date('2026-12-30T00:00:00.000Z'),
        },
      },
      {
        operation: valueOperation('clear-next-action-date', 'NextActionDate', {
          nextActionDate: null,
        }),
        expected: { ...item, nextActionDate: null },
      },
      {
        operation: valueOperation('next-action-hour', 'NextActionHour', {
          nextActionHour: 9,
        }),
        expected: { ...item, nextActionHour: 9 },
      },
      {
        operation: valueOperation('clear-next-action-hour', 'NextActionHour', {
          nextActionHour: null,
        }),
        expected: { ...item, nextActionHour: null },
      },
      {
        operation: valueOperation('replace-depended-issue', 'DependedIssue', {
          dependedIssueUrls: ['u'],
          replaceExisting: true,
        }),
        expected: { ...item, dependedIssueUrls: ['u'] },
      },
      {
        operation: valueOperation('append-depended-issue', 'DependedIssue', {
          dependedIssueUrls: ['u'],
          replaceExisting: false,
        }),
        expected: { ...item, dependedIssueUrls: ['u'] },
      },
      {
        operation: valueOperation('in-tmux-by-human', 'InTmuxByHuman', {}),
        expected: { ...item, status: 'In Tmux by human' },
      },
      {
        operation: valueOperation('close-completed', 'Close', {
          isClosed: true,
          closeReason: 'completed',
        }),
        expected: { ...item, isClosed: true },
      },
      {
        operation: valueOperation('close-not-planned', 'Close', {
          isClosed: true,
          closeReason: 'notPlanned',
        }),
        expected: { ...item, isClosed: true },
      },
      {
        operation: valueOperation('reopen', 'Close', { isClosed: false }),
        expected: { ...item, isClosed: false },
      },
      {
        operation: valueOperation('reopen', 'Close', { isClosed: false }),
        expected: { ...item, isClosed: false },
      },
    ];
    for (const testCase of cases) {
      expect(
        overlayProjectItemWithPendingOperations(item, [testCase.operation]),
      ).toEqual(testCase.expected);
    }
  });

  it('overlays depended issue URL arrays', () => {
    const cases: Array<{
      item: ProjectItem;
      operation: PendingOperation;
      expected: ProjectItem;
    }> = [
      {
        item: { ...item, dependedIssueUrls: ['x'] },
        operation: valueOperation('replace-depended-issues', 'DependedIssue', {
          dependedIssueUrls: ['a', 'b'],
          replaceExisting: true,
        }),
        expected: { ...item, dependedIssueUrls: ['a', 'b'] },
      },
      {
        item: { ...item, dependedIssueUrls: ['x'] },
        operation: valueOperation(
          'replace-depended-issues-with-prepared-array',
          'DependedIssue',
          {
            dependedIssueUrls: ['a', 'b'],
            replaceExisting: true,
          },
        ),
        expected: { ...item, dependedIssueUrls: ['a', 'b'] },
      },
      {
        item: { ...item, dependedIssueUrls: ['x'] },
        operation: valueOperation('clear-depended-issues', 'DependedIssue', {
          dependedIssueUrls: [],
          replaceExisting: true,
        }),
        expected: { ...item, dependedIssueUrls: [] },
      },
      {
        item: { ...item, dependedIssueUrls: ['x'] },
        operation: valueOperation('append-depended-issues', 'DependedIssue', {
          dependedIssueUrls: ['a', 'b'],
          replaceExisting: false,
        }),
        expected: { ...item, dependedIssueUrls: ['x', 'a', 'b'] },
      },
      {
        item: { ...item, dependedIssueUrls: ['x', 'a'] },
        operation: valueOperation(
          'append-existing-depended-issue',
          'DependedIssue',
          {
            dependedIssueUrls: ['a'],
            replaceExisting: false,
          },
        ),
        expected: { ...item, dependedIssueUrls: ['x', 'a'] },
      },
      {
        item: { ...item, dependedIssueUrls: ['x'] },
        operation: valueOperation(
          'append-empty-depended-issues',
          'DependedIssue',
          {
            dependedIssueUrls: [],
            replaceExisting: false,
          },
        ),
        expected: { ...item, dependedIssueUrls: ['x'] },
      },
    ];
    for (const testCase of cases) {
      expect(
        overlayProjectItemWithPendingOperations(testCase.item, [
          testCase.operation,
        ]),
      ).toEqual(testCase.expected);
    }
  });

  it('leaves value-carrying non-field operations unchanged', () => {
    const cases: Array<{
      kind: PendingOperationKind;
      value: Extract<PendingOperation, { value: unknown }>['value'];
    }> = [
      {
        kind: 'Review',
        value: { reviewAction: 'requestChanges', commentBody: null },
      },
      {
        kind: 'Triage',
        value: { triageAction: 'snooze1Hour', commentBody: null },
      },
      { kind: 'Comment', value: { commentBody: 'comment' } },
      { kind: 'DeleteAllComments', value: {} },
      { kind: 'IssueRename', value: { newTitle: 'New title' } },
      { kind: 'IssueBodyUpdate', value: { body: 'body' } },
      {
        kind: 'IssueCommentBodyUpdate',
        value: { commentId: 'comment-1', body: 'body' },
      },
      {
        kind: 'ReviewComment',
        value: { path: 'src/file.ts', line: 1, side: 'LEFT', body: 'body' },
      },
      {
        kind: 'AttachmentUpload',
        value: { fileName: 'file.txt', contentBase64: 'YQ==' },
      },
      { kind: 'StoryAdd', value: { storyName: 'Story', color: '#000000' } },
      {
        kind: 'StoryRename',
        value: { storyOptionId: 's1', newName: 'New story' },
      },
      {
        kind: 'StoryColor',
        value: { storyOptionId: 's1', newColor: '#ffffff' },
      },
      {
        kind: 'StoryDescription',
        value: { storyOptionId: 's1', description: 'description' },
      },
      {
        kind: 'StoryReorder',
        value: {
          storyOptionId: 's1',
          direction: 'down',
          targetStoryOptionId: null,
        },
      },
      { kind: 'StorySortByColor', value: {} },
      {
        kind: 'CreateIssue',
        value: {
          nameWithOwner: 'owner/repo',
          title: 'Title',
          body: 'body',
          storyName: null,
          agentOptionId: null,
          referenceUrl: null,
        },
      },
      {
        kind: 'CreateWorkflowIssue',
        value: { nameWithOwner: 'owner/repo', title: 'Title', body: 'body' },
      },
      {
        kind: 'CreateTaskStatus',
        value: { nameWithOwner: 'owner/repo', title: 'Title' },
      },
      { kind: 'Timer', value: { durationSeconds: null } },
      {
        kind: 'TimerSettings',
        value: { timerMode: true, projectMinutes: { 'owner/repo': 10 } },
      },
      {
        kind: 'ProjectMaximumPreparingIssues',
        value: { maximumPreparingIssuesCount: 3 },
      },
    ];
    for (const testCase of cases) {
      expect(
        overlayProjectItemWithPendingOperations(item, [
          valueOperation(testCase.kind, testCase.kind, testCase.value),
        ]),
      ).toEqual(item);
    }
  });
});
