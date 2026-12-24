import type { PendingOperation } from '../domain/PendingOperation';
import type { Project } from '../domain/Project';
import type { ProjectItem } from '../domain/ProjectItem';
import type { ScreenSnapshot } from '../domain/ScreenSnapshot';
import type { Story } from '../domain/Story';
import { reconcileProjectItemsWithServer } from '../domain/SyncReconciliation';

export type ScreenData = {
  snapshot: ScreenSnapshot;
  project: Project;
  stories: Story[];
  items: ProjectItem[];
};

export const screenDataBuild = (
  snapshot: ScreenSnapshot,
  project: Project,
  stories: Story[],
  items: ProjectItem[],
  pendingOperations: PendingOperation[],
): ScreenData => ({
  snapshot,
  project,
  stories,
  items: reconcileProjectItemsWithServer(items, pendingOperations),
});
