import type { Comment } from '../domain/Comment';
import { overlayCommentsWithPendingComments } from '../domain/CommentOverlay';
import type { ProjectOrItemPendingOperation } from '../domain/PendingOperation';
import type { Project } from '../domain/Project';
import type { ProjectItem } from '../domain/ProjectItem';
import type { ProjectItemDetail } from '../domain/ProjectItemDetail';
import type { PendingReviewComment } from '../domain/ReviewCommentOverlay';
import type { ScreenSnapshot } from '../domain/ScreenSnapshot';
import type { Story } from '../domain/Story';
import { reconcileProjectItemsWithServer } from '../domain/SyncReconciliation';

export type ScreenData = {
  snapshot: ScreenSnapshot;
  project: Project;
  stories: Story[];
  items: ProjectItem[];
  rejectedOperationCount: number;
  pendingReviewComments?: PendingReviewComment[];
  itemDetail?: ScreenItemDetail;
};

export type ScreenItemDetail = {
  projectItemId: string;
  detail: ProjectItemDetail | null;
  comments: Comment[];
};

export const screenDataBuild = (
  snapshot: ScreenSnapshot,
  project: Project,
  stories: Story[],
  items: ProjectItem[],
  pendingOperations: ProjectOrItemPendingOperation[],
  itemDetail?: ScreenItemDetail,
): ScreenData => {
  const screen: ScreenData = {
    snapshot,
    project,
    stories,
    items: reconcileProjectItemsWithServer(items, pendingOperations),
    rejectedOperationCount: pendingOperations.filter(
      (operation) => operation.state === 'Rejected',
    ).length,
    pendingReviewComments: pendingOperations.flatMap((operation) => {
      if (
        operation.kind !== 'ReviewComment' ||
        (itemDetail && operation.projectItemId !== itemDetail.projectItemId) ||
        (operation.state !== 'Queued' && operation.state !== 'Sending')
      )
        return [];
      const value = operation.value as {
        path: string;
        line: number;
        side: 'LEFT' | 'RIGHT';
        body: string;
      };
      return [{ operationId: operation.operationId, ...value }];
    }),
  };
  if (itemDetail)
    screen.itemDetail = {
      ...itemDetail,
      comments: overlayCommentsWithPendingComments(
        itemDetail.projectItemId,
        itemDetail.comments,
        pendingOperations,
        'You',
      ),
    };
  return screen;
};
