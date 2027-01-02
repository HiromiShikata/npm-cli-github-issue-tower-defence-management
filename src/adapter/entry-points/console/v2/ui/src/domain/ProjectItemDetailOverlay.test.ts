import { describe, expect, it } from 'vitest';
import type { Comment } from './Comment';
import type { ProjectOrItemPendingOperation } from './PendingOperation';
import type { ProjectItemDetail } from './ProjectItemDetail';
import {
  overlayCommentBodiesWithPendingOperations,
  overlayProjectItemDetailWithPendingOperations,
} from './ProjectItemDetailOverlay';

const detail: ProjectItemDetail = {
  projectItemId: 'item-1',
  title: 'Server title',
  body: 'Server body',
  updatedAt: new Date('2026-12-28T00:00:00Z'),
};
const comments: Comment[] = [
  {
    commentId: 'comment-1',
    projectItemId: 'item-1',
    author: 'A',
    body: 'First body',
    createdAt: new Date('2026-12-28T00:00:00Z'),
  },
  {
    commentId: 'comment-2',
    projectItemId: 'item-1',
    author: 'B',
    body: 'Second body',
    createdAt: new Date('2026-12-28T00:01:00Z'),
  },
];
const operation = (
  operationId: string,
  projectItemId: string,
  state: ProjectOrItemPendingOperation['state'],
  kind: ProjectOrItemPendingOperation['kind'],
  value: Record<string, string>,
  createdAt: string,
): ProjectOrItemPendingOperation =>
  ({
    operationId,
    projectItemId,
    state,
    attemptCount: 0,
    rejectionReason: null,
    createdAt: new Date(createdAt),
    kind,
    value,
  }) as ProjectOrItemPendingOperation;

describe('overlayProjectItemDetailWithPendingOperations', () => {
  it.each([
    {
      name: 'uses the latest queued and sending issue edits',
      operations: [
        operation(
          'rename-old',
          'item-1',
          'Queued',
          'IssueRename',
          { newTitle: 'Old title' },
          '2026-12-28T00:01:00Z',
        ),
        operation(
          'rename-new',
          'item-1',
          'Sending',
          'IssueRename',
          { newTitle: 'New title' },
          '2026-12-28T00:02:00Z',
        ),
        operation(
          'body-old',
          'item-1',
          'Queued',
          'IssueBodyUpdate',
          { body: 'Old body' },
          '2026-12-28T00:01:00Z',
        ),
        operation(
          'body-new',
          'item-1',
          'Sending',
          'IssueBodyUpdate',
          { body: 'New body' },
          '2026-12-28T00:02:00Z',
        ),
      ],
      applies: true,
      expectedTitle: 'New title',
      expectedBody: 'New body',
    },
    {
      name: 'ignores rejected and other-item operations',
      operations: [
        operation(
          'rejected',
          'item-1',
          'Rejected',
          'IssueRename',
          { newTitle: 'Rejected title' },
          '2026-12-28T00:03:00Z',
        ),
        operation(
          'other-item',
          'item-2',
          'Queued',
          'IssueBodyUpdate',
          { body: 'Other body' },
          '2026-12-28T00:04:00Z',
        ),
      ],
      applies: false,
      expectedTitle: 'Server title',
      expectedBody: 'Server body',
    },
    {
      name: 'returns the same detail with no operations',
      operations: [],
      applies: false,
      expectedTitle: 'Server title',
      expectedBody: 'Server body',
    },
  ])('$name', ({ operations, applies, expectedTitle, expectedBody }) => {
    const result = overlayProjectItemDetailWithPendingOperations(
      detail,
      operations,
    );
    expect(result).toEqual({
      ...detail,
      title: expectedTitle,
      body: expectedBody,
    });
    expect(applies).toBe(
      expectedTitle !== detail.title || expectedBody !== detail.body,
    );
  });

  it('returns the input detail reference when no operation applies', () => {
    const result = overlayProjectItemDetailWithPendingOperations(detail, [
      operation(
        'rejected',
        'item-1',
        'Rejected',
        'IssueRename',
        { newTitle: 'Rejected title' },
        '2026-12-28T00:03:00Z',
      ),
    ]);
    expect(result).toBe(detail);
  });

  it('replays a pending checkbox operation over a newer server body', () => {
    const serverDetail = {
      ...detail,
      body: '- [ ] first\n- [x] second\nServer addition',
    };
    const result = overlayProjectItemDetailWithPendingOperations(serverDetail, [
      operation(
        'body-toggle',
        'item-1',
        'Queued',
        'IssueBodyUpdate',
        {
          body: '- [x] first\n- [x] second',
          previousBody: '- [ ] first\n- [x] second',
        },
        '2026-12-28T00:02:00Z',
      ),
    ]);
    expect(result.body).toBe('- [x] first\n- [x] second\nServer addition');
  });
});

describe('overlayCommentBodiesWithPendingOperations', () => {
  it.each([
    {
      name: 'updates only the matching comment with its latest pending body',
      projectItemId: 'item-1',
      operations: [
        operation(
          'comment-old',
          'item-1',
          'Queued',
          'IssueCommentBodyUpdate',
          { commentId: 'comment-1', body: 'Old edit' },
          '2026-12-28T00:02:00Z',
        ),
        operation(
          'comment-new',
          'item-1',
          'Sending',
          'IssueCommentBodyUpdate',
          { commentId: 'comment-1', body: 'Latest edit' },
          '2026-12-28T00:03:00Z',
        ),
      ],
      expectedBodies: ['Latest edit', 'Second body'],
    },
    {
      name: 'keeps order and ignores rejected or unrelated operations',
      projectItemId: 'item-1',
      operations: [
        operation(
          'rejected',
          'item-1',
          'Rejected',
          'IssueCommentBodyUpdate',
          { commentId: 'comment-1', body: 'Rejected edit' },
          '2026-12-28T00:04:00Z',
        ),
        operation(
          'other-project',
          'item-2',
          'Queued',
          'IssueCommentBodyUpdate',
          { commentId: 'comment-2', body: 'Other project edit' },
          '2026-12-28T00:05:00Z',
        ),
      ],
      expectedBodies: ['First body', 'Second body'],
    },
  ])('$name', ({ projectItemId, operations, expectedBodies }) => {
    const result = overlayCommentBodiesWithPendingOperations(
      projectItemId,
      comments,
      operations,
    );
    expect(result).toHaveLength(comments.length);
    expect(result.map((comment) => comment.commentId)).toEqual(
      comments.map((comment) => comment.commentId),
    );
    expect(result.map((comment) => comment.body)).toEqual(expectedBodies);
  });
});
