import type { Project } from '../../domain/Project';
import type { ProjectItem } from '../../domain/ProjectItem';
import type { Story } from '../../domain/Story';
import type { SyncCursor } from '../../domain/SyncCursor';

export type LocalSyncPatch = {
  project?: Project;
  upserts: ProjectItem[];
  deletedProjectItemIds: string[];
  storyUpserts: Story[];
  deletedStoryOptionIds: string[];
  cursor: SyncCursor;
};

export type LocalSyncPatchRepository = {
  applySyncPatch: (pjcode: string, patch: LocalSyncPatch) => Promise<void>;
};
