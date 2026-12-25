import { describe, expect, it } from 'vitest';
import type { Comment } from './Comment';
import { overlayCommentsWithPendingOperations } from './CommentOverlay';
import type { PendingOperation } from './PendingOperation';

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
        overlayCommentsWithPendingOperations('item-1', comments, [
          deleteAllCommentsOperation(state, 'item-1'),
        ]),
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

  it('appends queued and sending comment bodies in creation order', () => {
    const pendingOperations: PendingOperation[] = [
      {
        operationId: 'sending-comment',
        kind: 'Comment',
        projectItemId: 'item-1',
        value: { commentBody: 'Sending comment' },
        state: 'Sending',
        attemptCount: 1,
        rejectionReason: null,
        createdAt: new Date('2026-12-24T00:04:00Z'),
      },
      {
        operationId: 'queued-status-comment',
        kind: 'Status',
        projectItemId: 'item-1',
        value: {
          statusName: 'Awaiting Workspace',
          commentBody: 'Status comment',
        },
        state: 'Queued',
        attemptCount: 0,
        rejectionReason: null,
        createdAt: new Date('2026-12-24T00:03:00Z'),
      },
      {
        operationId: 'queued-empty-status-comment',
        kind: 'Status',
        projectItemId: 'item-1',
        value: { statusName: 'Preparation', commentBody: '' },
        state: 'Queued',
        attemptCount: 0,
        rejectionReason: null,
        createdAt: new Date('2026-12-24T00:05:00Z'),
      },
      {
        operationId: 'rejected-comment',
        kind: 'Comment',
        projectItemId: 'item-1',
        value: { commentBody: 'Rejected comment' },
        state: 'Rejected',
        attemptCount: 1,
        rejectionReason: 'rejected',
        createdAt: new Date('2026-12-24T00:02:30Z'),
      },
      {
        operationId: 'other-item-comment',
        kind: 'Comment',
        projectItemId: 'item-2',
        value: { commentBody: 'Other item comment' },
        state: 'Queued',
        attemptCount: 0,
        rejectionReason: null,
        createdAt: new Date('2026-12-24T00:02:00Z'),
      },
    ];

    expect(
      overlayCommentsWithPendingOperations(
        'item-1',
        comments,
        pendingOperations,
        'pending-author',
      ),
    ).toEqual([
      ...comments,
      {
        commentId: 'queued-status-comment',
        projectItemId: 'item-1',
        author: 'pending-author',
        body: 'Status comment',
        createdAt: new Date('2026-12-24T00:03:00Z'),
      },
      {
        commentId: 'sending-comment',
        projectItemId: 'item-1',
        author: 'pending-author',
        body: 'Sending comment',
        createdAt: new Date('2026-12-24T00:04:00Z'),
      },
    ]);
  });

  it('uses an empty author when pendingAuthor is not given', () => {
    const operation: PendingOperation = {
      operationId: 'queued-comment',
      kind: 'Comment',
      projectItemId: 'item-1',
      value: { commentBody: 'Pending comment' },
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: new Date('2026-12-24T00:03:00Z'),
    };

    expect(
      overlayCommentsWithPendingOperations('item-1', comments, [operation]),
    ).toEqual([
      ...comments,
      {
        commentId: 'queued-comment',
        projectItemId: 'item-1',
        author: '',
        body: 'Pending comment',
        createdAt: new Date('2026-12-24T00:03:00Z'),
      },
    ]);
  });

  it('hides existing and earlier comments but keeps later comments after delete-all-comments', () => {
    const pendingOperations: PendingOperation[] = [
      {
        operationId: 'comment-before-delete',
        kind: 'Comment',
        projectItemId: 'item-1',
        value: { commentBody: 'Before delete' },
        state: 'Queued',
        attemptCount: 0,
        rejectionReason: null,
        createdAt: new Date('2026-12-24T00:01:30Z'),
      },
      deleteAllCommentsOperation('Queued', 'item-1'),
      {
        operationId: 'comment-after-delete',
        kind: 'Comment',
        projectItemId: 'item-1',
        value: { commentBody: 'After delete' },
        state: 'Sending',
        attemptCount: 1,
        rejectionReason: null,
        createdAt: new Date('2026-12-24T00:03:00Z'),
      },
    ];

    expect(
      overlayCommentsWithPendingOperations(
        'item-1',
        comments,
        pendingOperations,
      ),
    ).toEqual([
      {
        commentId: 'comment-after-delete',
        projectItemId: 'item-1',
        author: '',
        body: 'After delete',
        createdAt: new Date('2026-12-24T00:03:00Z'),
      },
    ]);
  });
});
