import type { Comment } from './Comment';
import type { ProjectOrItemPendingOperation } from './PendingOperation';
import type { ProjectItemDetail } from './ProjectItemDetail';

const activeOperation = (operation: ProjectOrItemPendingOperation) =>
  operation.state === 'Queued' || operation.state === 'Sending';
type IssueRenameOperation = ProjectOrItemPendingOperation & {
  kind: 'IssueRename';
  value: { newTitle: string };
};
type IssueBodyUpdateOperation = ProjectOrItemPendingOperation & {
  kind: 'IssueBodyUpdate';
  value: { body: string };
};
type IssueCommentBodyUpdateOperation = ProjectOrItemPendingOperation & {
  kind: 'IssueCommentBodyUpdate';
  value: { commentId: string; body: string };
};

export const overlayProjectItemDetailWithPendingOperations = (
  detail: ProjectItemDetail,
  operations: ProjectOrItemPendingOperation[],
): ProjectItemDetail => {
  const applicable = operations.filter(
    (operation) =>
      operation.projectItemId === detail.projectItemId &&
      activeOperation(operation),
  );
  const rename = applicable
    .filter(
      (operation): operation is IssueRenameOperation =>
        operation.kind === 'IssueRename',
    )
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
    .at(-1);
  const body = applicable
    .filter(
      (operation): operation is IssueBodyUpdateOperation =>
        operation.kind === 'IssueBodyUpdate',
    )
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
    .at(-1);
  if (!rename && !body) return detail;
  return {
    ...detail,
    ...(rename ? { title: rename.value.newTitle } : {}),
    ...(body ? { body: body.value.body } : {}),
  };
};

export const overlayCommentBodiesWithPendingOperations = (
  projectItemId: string,
  comments: Comment[],
  operations: ProjectOrItemPendingOperation[],
): Comment[] => {
  const latestBodies = new Map<string, { body: string; createdAt: number }>();
  for (const operation of operations) {
    if (
      operation.projectItemId !== projectItemId ||
      !activeOperation(operation) ||
      operation.kind !== 'IssueCommentBodyUpdate'
    )
      continue;
    const commentOperation = operation as IssueCommentBodyUpdateOperation;
    const createdAt = commentOperation.createdAt.getTime();
    const current = latestBodies.get(commentOperation.value.commentId);
    if (!current || createdAt >= current.createdAt)
      latestBodies.set(commentOperation.value.commentId, {
        body: commentOperation.value.body,
        createdAt,
      });
  }
  if (latestBodies.size === 0) return comments;
  return comments.map((comment) => {
    const pendingBody = latestBodies.get(comment.commentId);
    return pendingBody ? { ...comment, body: pendingBody.body } : comment;
  });
};
