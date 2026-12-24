import { describe, expect, it } from 'vitest';
import type { Comment } from './Comment';
import type { PendingOperation } from './PendingOperation';
import { overlayCommentsWithPendingOperations } from './CommentOverlay';

const comments: Comment[] = [
  {
    commentId: 'comment-1',
    projectItemId: 'item-1',
    author: 'alice',
    body: 'First comment',
    createdAt: new Date('2026-12-24T00:00:00Z'),
  },
  {
    commentId: 'comment-2',
    projectItemId: 'item-1',
    author: 'bob',
    body: 'Second comment',
    createdAt: new Date('2026-12-24T00:01:00Z'),
  },
];

const deleteAllCommentsOperation = (
  state: PendingOperation['state'],
  projectItemId: string,
): PendingOperation => ({
  operationId: `${state}-${projectItemId}`,
  kind: 'DeleteAllComments',
  projectItemId,
  change: { field: 'none' },
  state,
  attemptCount: 0,
  rejectionReason: null,
  createdAt: new Date('2026-12-24T00:02:00Z'),
});

const setStatusOperation: PendingOperation = {
  operationId: 'queued-status-item-1',
  kind: 'SetStatus',
  projectItemId: 'item-1',
  change: { field: 'status', status: 'Preparation' },
  state: 'Queued',
  attemptCount: 0,
  rejectionReason: null,
  createdAt: new Date('2026-12-24T00:03:00Z'),
};

describe('overlayCommentsWithPendingOperations', () => {
  it('hides comments for queued or sending delete-all-comments operations on the item', () => {
    const cases: Array<PendingOperation['state']> = ['Queued', 'Sending'];

    for (const state of cases) {
      expect(
        overlayCommentsWithPendingOperations(
          'item-1',
          comments,
          [deleteAllCommentsOperation(state, 'item-1')],
        ),
      ).toEqual([]);
    }
  });

  it('keeps comments unchanged when no applicable delete-all-comments operation is pending', () => {
    const cases: PendingOperation[][] = [
      [deleteAllCommentsOperation('Rejected', 'item-1')],
      [deleteAllCommentsOperation('Queued', 'item-2')],
      [deleteAllCommentsOperation('Sending', 'item-2')],
      [setStatusOperation],
      [],
    ];

    for (const pendingOperations of cases) {
      expect(
        overlayCommentsWithPendingOperations(
          'item-1',
          comments,
          pendingOperations,
        ),
      ).toEqual(comments);
    }
  });
});
