import type { Comment } from './Comment';
import type { ProjectOrItemPendingOperation } from './PendingOperation';

export const overlayCommentsWithPendingOperations = (
  projectItemId: string,
  comments: Comment[],
  pendingOperations: ProjectOrItemPendingOperation[],
): Comment[] => {
  const hasPendingDeleteAllComments = pendingOperations.some(
    (operation) =>
      operation.projectItemId === projectItemId &&
      operation.kind === 'DeleteAllComments' &&
      (operation.state === 'Queued' || operation.state === 'Sending'),
  );
  return hasPendingDeleteAllComments ? [] : comments;
};

export const overlayCommentsWithPendingComments = (
  projectItemId: string,
  comments: Comment[],
  pendingOperations: ProjectOrItemPendingOperation[],
  pendingAuthor: string,
): Comment[] => {
  const applicableOperations = pendingOperations.filter(
    (operation) =>
      operation.projectItemId === projectItemId &&
      (operation.state === 'Queued' || operation.state === 'Sending'),
  );
  const latestDeleteAllCommentsOperation =
    applicableOperations.reduce<ProjectOrItemPendingOperation | null>(
      (latestOperation, operation) =>
        operation.kind !== 'DeleteAllComments' ||
        (latestOperation !== null &&
          latestOperation.createdAt.getTime() >= operation.createdAt.getTime())
          ? latestOperation
          : operation,
      null,
    );
  const pendingComments = applicableOperations
    .filter(
      (operation) =>
        operation.kind === 'Comment' || operation.kind === 'Status',
    )
    .filter(
      (operation) =>
        latestDeleteAllCommentsOperation === null ||
        operation.createdAt.getTime() >=
          latestDeleteAllCommentsOperation.createdAt.getTime(),
    )
    .sort(
      (firstOperation, secondOperation) =>
        firstOperation.createdAt.getTime() -
        secondOperation.createdAt.getTime(),
    )
    .flatMap((operation) => {
      if (!('value' in operation) || operation.value === undefined) return [];
      if (!('commentBody' in operation.value)) return [];
      if (typeof operation.value.commentBody !== 'string') return [];
      if (operation.value.commentBody.length === 0) return [];
      return [
        {
          commentId: operation.operationId,
          projectItemId,
          author: pendingAuthor,
          body: operation.value.commentBody,
          createdAt: operation.createdAt,
        },
      ];
    });

  return latestDeleteAllCommentsOperation === null
    ? [...comments, ...pendingComments]
    : pendingComments;
};
