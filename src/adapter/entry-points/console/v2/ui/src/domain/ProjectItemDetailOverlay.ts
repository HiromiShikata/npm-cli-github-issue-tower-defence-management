import { mergeMarkdownCheckboxOperation } from '../pages/project-item-detail/domain/markdownCheckbox';
import type { Comment } from './Comment';
import type { ProjectOrItemPendingOperation } from './PendingOperation';
import type { ProjectItemDetail } from './ProjectItemDetail';

const activeOperation = (operation: ProjectOrItemPendingOperation) =>
  operation.state === 'Queued' || operation.state === 'Sending';
type IssueRenameOperation = Extract<
  ProjectOrItemPendingOperation,
  { kind: 'IssueRename' }
>;
type IssueBodyUpdateOperation = Extract<
  ProjectOrItemPendingOperation,
  { kind: 'IssueBodyUpdate' }
>;
type IssueCommentBodyUpdateOperation = Extract<
  ProjectOrItemPendingOperation,
  { kind: 'IssueCommentBodyUpdate' }
>;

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
  const bodyOperations = applicable
    .filter(
      (operation): operation is IssueBodyUpdateOperation =>
        operation.kind === 'IssueBodyUpdate',
    )
    .sort(
      (left, right) => left.createdAt.getTime() - right.createdAt.getTime(),
    );
  const body = bodyOperations.reduce(
    (current, operation) =>
      operation.value.previousBody === undefined
        ? operation.value.body
        : (mergeMarkdownCheckboxOperation(
            current,
            operation.value.previousBody,
            operation.value.body,
          ) ?? current),
    detail.body,
  );
  if (!rename && body === detail.body) return detail;
  return {
    ...detail,
    ...(rename ? { title: rename.value.newTitle } : {}),
    ...(body !== detail.body ? { body } : {}),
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
    if (!pendingBody) return comment;
    const operationsForComment = operations
      .filter(
        (operation): operation is IssueCommentBodyUpdateOperation =>
          operation.kind === 'IssueCommentBodyUpdate' &&
          operation.projectItemId === projectItemId &&
          activeOperation(operation) &&
          (operation as IssueCommentBodyUpdateOperation).value.commentId ===
            comment.commentId,
      )
      .sort(
        (left, right) => left.createdAt.getTime() - right.createdAt.getTime(),
      );
    const body = operationsForComment.reduce(
      (current, operation) =>
        operation.value.previousBody === undefined
          ? operation.value.body
          : (mergeMarkdownCheckboxOperation(
              current,
              operation.value.previousBody,
              operation.value.body,
            ) ?? current),
      comment.body,
    );
    return { ...comment, body };
  });
};
