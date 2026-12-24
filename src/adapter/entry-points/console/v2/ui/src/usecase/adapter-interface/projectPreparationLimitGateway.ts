import type { ProjectPreparationLimit } from '../../domain/ProjectPreparationLimit';

export type ProjectPreparationLimitReadResult =
  | { kind: 'read'; projects: ProjectPreparationLimit[] }
  | { kind: 'notReached' };

export type ProjectPreparationLimitGateway = {
  readProjectPreparationLimits: () => Promise<ProjectPreparationLimitReadResult>;
};
