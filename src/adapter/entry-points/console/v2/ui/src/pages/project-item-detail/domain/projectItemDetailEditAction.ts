import type { PendingOperationDraft } from '../../../usecase/pendingOperationCreate';

export type ProjectItemDetailEditAction =
  | { type: 'RenameIssue'; newTitle: string; previousTitle: string }
  | { type: 'UpdateIssueBody'; body: string; previousBody: string }
  | {
      type: 'UpdateIssueCommentBody';
      commentId: string;
      body: string;
      previousBody: string;
    };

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
      value: { newTitle: action.newTitle, previousTitle: action.previousTitle },
    };
  if (action.type === 'UpdateIssueBody')
    return {
      operationId,
      projectItemId,
      kind: 'IssueBodyUpdate',
      value: { body: action.body, previousBody: action.previousBody },
    };
  return {
    operationId,
    projectItemId,
    kind: 'IssueCommentBodyUpdate',
    value: {
      commentId: action.commentId,
      body: action.body,
      previousBody: action.previousBody,
    },
  };
};
