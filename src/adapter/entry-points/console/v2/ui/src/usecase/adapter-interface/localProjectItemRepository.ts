import type { ProjectItem } from '../../domain/ProjectItem';
export type LocalProjectItemRepository = {
  listByProject: (pjcode: string) => Promise<ProjectItem[]>;
  replaceAll: (pjcode: string, items: ProjectItem[]) => Promise<void>;
  upsertMany: (pjcode: string, items: ProjectItem[]) => Promise<void>;
  deleteMany: (pjcode: string, projectItemIds: string[]) => Promise<void>;
};
