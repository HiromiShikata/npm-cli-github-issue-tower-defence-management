import { describe, expect, it } from 'vitest';
import type { PendingOperation } from '../domain/PendingOperation';
import type { ProjectItem } from '../domain/ProjectItem';
import { screenDataBuild } from './screenData';

const item: ProjectItem = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Item',
  status: 'Todo by human',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date(0),
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};
const operation = (
  operationId: string,
  kind: PendingOperation['kind'],
  value: Record<string, string>,
  createdAt: string,
): PendingOperation =>
  ({
    operationId,
    projectItemId: 'item-1',
    kind,
    value,
    state: 'Queued',
    attemptCount: 0,
    rejectionReason: null,
    createdAt: new Date(createdAt),
  }) as PendingOperation;

describe('screenDataBuild item detail edit overlays', () => {
  it('applies pending title, body, and comment edits to the screen item detail', () => {
    const screen = screenDataBuild(
      { screenUrl: '/detail', revision: 1, pinnedAt: new Date(0) },
      {
        pjcode: 'p',
        name: 'Project',
        githubProjectUrl: 'https://github.com/example/project',
      },
      [],
      [item],
      [
        operation(
          'rename',
          'IssueRename',
          { newTitle: 'Pending title' },
          '2026-12-28T00:01:00Z',
        ),
        operation(
          'body',
          'IssueBodyUpdate',
          { body: 'Pending body' },
          '2026-12-28T00:02:00Z',
        ),
        operation(
          'comment',
          'IssueCommentBodyUpdate',
          { commentId: 'comment-1', body: 'Pending comment' },
          '2026-12-28T00:03:00Z',
        ),
      ],
      {
        projectItemId: 'item-1',
        detail: {
          projectItemId: 'item-1',
          title: 'Server title',
          body: 'Server body',
          updatedAt: new Date(0),
        },
        comments: [
          {
            commentId: 'comment-1',
            projectItemId: 'item-1',
            author: 'A',
            body: 'Server comment',
            createdAt: new Date(0),
          },
          {
            commentId: 'comment-2',
            projectItemId: 'item-1',
            author: 'B',
            body: 'Other comment',
            createdAt: new Date(0),
          },
        ],
      },
    );
    expect(screen.itemDetail?.detail).toMatchObject({
      title: 'Pending title',
      body: 'Pending body',
    });
    expect(screen.itemDetail?.comments.map((comment) => comment.body)).toEqual([
      'Pending comment',
      'Other comment',
    ]);
  });
});
