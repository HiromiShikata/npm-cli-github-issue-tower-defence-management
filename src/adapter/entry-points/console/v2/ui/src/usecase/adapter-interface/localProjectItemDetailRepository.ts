import type { ProjectItemDetail } from '../../domain/ProjectItemDetail';
export type LocalProjectItemDetailRepository = {
  find: (projectItemId: string) => Promise<ProjectItemDetail | undefined>;
  save: (detail: ProjectItemDetail) => Promise<void>;
  delete: (projectItemId: string) => Promise<void>;
};
