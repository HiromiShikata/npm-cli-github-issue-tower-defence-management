import type { Comment } from './Comment';
import type { PendingOperation } from './PendingOperation';

export const overlayCommentsWithPendingOperations = (
  projectItemId: string,
  comments: Comment[],
  pendingOperations: PendingOperation[],
  pendingAuthor?: string,
): Comment[] => {
  const applicableOperations = pendingOperations.filter(
    (operation) =>
      operation.projectItemId === projectItemId &&
      (operation.state === 'Queued' || operation.state === 'Sending'),
  );
  const deleteAllCommentsOperations = applicableOperations.filter(
    (operation) => operation.kind === 'DeleteAllComments',
  );
  const latestDeleteAllCommentsOperation =
    deleteAllCommentsOperations.reduce<PendingOperation | null>(
      (latestOperation, operation) =>
        latestOperation === null ||
        operation.createdAt.getTime() > latestOperation.createdAt.getTime()
          ? operation
          : latestOperation,
      null,
    );
  const commentOperations = applicableOperations
    .filter((operation) => {
      if (
        latestDeleteAllCommentsOperation !== null &&
        operation.createdAt.getTime() <
          latestDeleteAllCommentsOperation.createdAt.getTime()
      ) {
        return false;
      }
      return operation.kind === 'Comment' || operation.kind === 'Status';
    })
    .sort(
      (firstOperation, secondOperation) =>
        firstOperation.createdAt.getTime() -
        secondOperation.createdAt.getTime(),
    );
  const pendingComments = commentOperations.flatMap((operation) => {
    if (!('value' in operation) || operation.value === undefined) return [];
    if (!('commentBody' in operation.value)) return [];
    if (typeof operation.value.commentBody !== 'string') return [];
    if (operation.value.commentBody.length === 0) return [];
    return [
      {
        commentId: operation.operationId,
        projectItemId,
        author: pendingAuthor ?? '',
        body: operation.value.commentBody,
        createdAt: operation.createdAt,
      },
    ];
  });

  return latestDeleteAllCommentsOperation === null
    ? [...comments, ...pendingComments]
    : pendingComments;
};
