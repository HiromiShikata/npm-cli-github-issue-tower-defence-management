import { describe, expect, it } from 'vitest';
import type { PendingOperationDraft } from '../../../usecase/pendingOperationCreate';
import { buildProjectItemDetailEditDraft, type ProjectItemDetailEditAction } from './projectItemDetailEditAction';

describe('buildProjectItemDetailEditDraft', () => {
  it.each([
    { action: { type: 'RenameIssue', newTitle: 'New title' } as const, expected: { kind: 'IssueRename', value: { newTitle: 'New title' } } },
    { action: { type: 'UpdateIssueBody', body: 'New body' } as const, expected: { kind: 'IssueBodyUpdate', value: { body: 'New body' } } },
    { action: { type: 'UpdateIssueCommentBody', commentId: 'comment-1', body: 'New comment' } as const, expected: { kind: 'IssueCommentBodyUpdate', value: { commentId: 'comment-1', body: 'New comment' } } },
  ])('$action.type creates the matching pending operation draft', ({ action, expected }) => {
    const result = buildProjectItemDetailEditDraft(action satisfies ProjectItemDetailEditAction, 'item-1', 'operation-1');
    expect(result).toEqual({ operationId: 'operation-1', projectItemId: 'item-1', ...expected } satisfies PendingOperationDraft);
  });
});
