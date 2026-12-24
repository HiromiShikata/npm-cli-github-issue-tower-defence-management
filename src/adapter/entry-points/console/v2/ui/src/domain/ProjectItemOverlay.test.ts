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
});
