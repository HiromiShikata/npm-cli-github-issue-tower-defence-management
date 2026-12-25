import type { ProjectPreparationLimitList } from '../../domain/ProjectPreparationLimit';

export type LocalProjectPreparationLimitRepository = {
  load: () => Promise<ProjectPreparationLimitList | null>;
  save: (list: ProjectPreparationLimitList) => Promise<void>;
};
