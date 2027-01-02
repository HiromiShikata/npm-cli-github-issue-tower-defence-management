import type { Comment } from '../domain/Comment';
import { overlayCommentsWithPendingComments } from '../domain/CommentOverlay';
import type { ProjectOrItemPendingOperation } from '../domain/PendingOperation';
import type { Project } from '../domain/Project';
import type { ProjectItem } from '../domain/ProjectItem';
import type { ProjectItemDetail } from '../domain/ProjectItemDetail';
import {
  overlayCommentBodiesWithPendingOperations,
  overlayProjectItemDetailWithPendingOperations,
} from '../domain/ProjectItemDetailOverlay';
import type { ScreenSnapshot } from '../domain/ScreenSnapshot';
import type { Story } from '../domain/Story';
import { reconcileProjectItemsWithServer } from '../domain/SyncReconciliation';

export type ScreenData = {
  snapshot: ScreenSnapshot;
  project: Project;
  stories: Story[];
  items: ProjectItem[];
  rejectedOperationCount: number;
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
  };
  if (itemDetail)
    screen.itemDetail = {
      ...itemDetail,
      detail:
        itemDetail.detail === null
          ? null
          : overlayProjectItemDetailWithPendingOperations(
              itemDetail.detail,
              pendingOperations,
            ),
      comments: overlayCommentBodiesWithPendingOperations(
        itemDetail.projectItemId,
        overlayCommentsWithPendingComments(
          itemDetail.projectItemId,
          itemDetail.comments,
          pendingOperations,
          'You',
        ),
        pendingOperations,
      ),
    };
  return screen;
};
