import type { PendingOperationDraft } from '../../../usecase/pendingOperationCreate';

export type ProjectItemDetailEditAction =
  | { type: 'RenameIssue'; newTitle: string }
  | { type: 'UpdateIssueBody'; body: string }
  | { type: 'UpdateIssueCommentBody'; commentId: string; body: string };

export const buildProjectItemDetailEditDraft = (
  action: ProjectItemDetailEditAction,
  projectItemId: string,
  operationId: string,
): PendingOperationDraft => {
  if (action.type === 'RenameIssue')
    return {
      operationId,
      projectItemId,
      kind: 'IssueRename',
      value: { newTitle: action.newTitle },
    };
  if (action.type === 'UpdateIssueBody')
    return {
      operationId,
      projectItemId,
      kind: 'IssueBodyUpdate',
      value: { body: action.body },
    };
  return {
    operationId,
    projectItemId,
    kind: 'IssueCommentBodyUpdate',
    value: { commentId: action.commentId, body: action.body },
  };
};
