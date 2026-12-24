import type { Comment } from './Comment';
import type { PendingOperation } from './PendingOperation';

export const overlayCommentsWithPendingOperations = (
  projectItemId: string,
  comments: Comment[],
  pendingOperations: PendingOperation[],
): Comment[] => {
  const hasPendingDeleteAllComments = pendingOperations.some(
    (operation) =>
      operation.projectItemId === projectItemId &&
      operation.kind === 'DeleteAllComments' &&
      (operation.state === 'Queued' || operation.state === 'Sending'),
  );

  return hasPendingDeleteAllComments ? [] : comments;
};
