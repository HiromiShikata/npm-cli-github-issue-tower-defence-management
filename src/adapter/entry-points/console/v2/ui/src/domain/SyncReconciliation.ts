import type { PendingOperation } from './PendingOperation';
import type { ProjectItem } from './ProjectItem';
import { overlayProjectItemWithPendingOperations } from './ProjectItemOverlay';

export const reconcileProjectItemsWithServer = (
  serverItems: ProjectItem[],
  pendingOperations: PendingOperation[],
): ProjectItem[] =>
  serverItems.map((item) =>
    overlayProjectItemWithPendingOperations(item, pendingOperations),
  );
