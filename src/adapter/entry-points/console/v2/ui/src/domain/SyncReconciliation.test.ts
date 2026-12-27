import { describe, expect, it } from 'vitest';
import type { PendingOperation } from './PendingOperation';
import type { ProjectItem } from './ProjectItem';
import { reconcileProjectItemsWithServer } from './SyncReconciliation';

const item = (projectItemId: string, status: string): ProjectItem => ({
  projectItemId,
  kind: 'Issue',
  number: 1,
  title: projectItemId,
  status,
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
});

const operation = (
  projectItemId: string,
  status: string,
): PendingOperation => ({
  operationId: `operation-${projectItemId}`,
  kind: 'Status',
  projectItemId,
  value: { statusName: status, commentBody: null },
  state: 'Queued',
  attemptCount: 0,
  rejectionReason: null,
  createdAt: new Date('2026-12-24T00:00:00Z'),
});

describe('SyncReconciliation', () => {
  it('keeps server order, uses server values without pending operations, and overlays pending values', () => {
    const serverItems = [
      item('item-2', 'Server two'),
      item('item-1', 'Server one'),
    ];
    expect(
      reconcileProjectItemsWithServer(serverItems, [
        operation('item-1', 'Client one'),
      ]),
    ).toEqual([item('item-2', 'Server two'), item('item-1', 'Client one')]);
  });

  it('does not mutate server items or pending operations', () => {
    const serverItems = [item('item-1', 'Server')];
    const pendingOperations = [operation('item-1', 'Client')];
    const beforeItems = structuredClone(serverItems);
    const beforeOperations = structuredClone(pendingOperations);
    reconcileProjectItemsWithServer(serverItems, pendingOperations);
    expect(serverItems).toEqual(beforeItems);
    expect(pendingOperations).toEqual(beforeOperations);
  });
});
