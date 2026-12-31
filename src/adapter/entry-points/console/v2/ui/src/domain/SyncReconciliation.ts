import type { ProjectOrItemPendingOperation } from './PendingOperation';
import type { ProjectItem } from './ProjectItem';
import { overlayProjectItemWithPendingOperations } from './ProjectItemOverlay';
import type { Story } from './Story';

export const OFFLINE_STORY_OPTION_ID_PREFIX = 'pending-story-';

export const reconcileProjectItemsWithServer = (
  serverItems: ProjectItem[],
  pendingOperations: ProjectOrItemPendingOperation[],
): ProjectItem[] =>
  serverItems.map((item) =>
    overlayProjectItemWithPendingOperations(item, pendingOperations),
  );

export const offlineStoryOptionIdsNoLongerPending = (
  localStories: Story[],
  pendingOperations: ProjectOrItemPendingOperation[],
): string[] => {
  const pendingOperationIds = new Set(
    pendingOperations.map((operation) => operation.operationId),
  );
  return localStories.flatMap((story) => {
    if (!story.storyOptionId.startsWith(OFFLINE_STORY_OPTION_ID_PREFIX))
      return [];
    const operationId = story.storyOptionId.slice(
      OFFLINE_STORY_OPTION_ID_PREFIX.length,
    );
    return pendingOperationIds.has(operationId) ? [] : [story.storyOptionId];
  });
};
