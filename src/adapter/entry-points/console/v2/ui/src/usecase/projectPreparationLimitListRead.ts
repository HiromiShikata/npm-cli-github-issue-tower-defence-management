import type { ProjectPreparationLimitList } from '../domain/ProjectPreparationLimit';
import type { LocalProjectPreparationLimitRepository } from './adapter-interface/localProjectPreparationLimitRepository';

export type ProjectPreparationLimitListReadDependencies = {
  projectPreparationLimitRepository: LocalProjectPreparationLimitRepository;
};

export const projectPreparationLimitListRead =
  ({
    projectPreparationLimitRepository,
  }: ProjectPreparationLimitListReadDependencies) =>
  (): Promise<ProjectPreparationLimitList | null> =>
    projectPreparationLimitRepository.load();
