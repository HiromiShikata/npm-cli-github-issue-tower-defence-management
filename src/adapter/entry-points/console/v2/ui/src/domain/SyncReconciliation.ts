import type { ProjectOrItemPendingOperation } from './PendingOperation';
import type { ProjectItem } from './ProjectItem';
import { overlayProjectItemWithPendingOperations } from './ProjectItemOverlay';

export const reconcileProjectItemsWithServer = (
  serverItems: ProjectItem[],
  pendingOperations: ProjectOrItemPendingOperation[],
): ProjectItem[] =>
  serverItems.map((item) =>
    overlayProjectItemWithPendingOperations(item, pendingOperations),
  );
