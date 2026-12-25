import {
  overlayProjectPreparationLimit,
  type ProjectPreparationLimitList,
} from '../domain/ProjectPreparationLimit';
import type { LocalPendingOperationRepository } from './adapter-interface/localPendingOperationRepository';
import type { LocalProjectPreparationLimitRepository } from './adapter-interface/localProjectPreparationLimitRepository';

export type ProjectPreparationLimitListReadDependencies = {
  projectPreparationLimitRepository: LocalProjectPreparationLimitRepository;
  pendingOperationRepository: LocalPendingOperationRepository;
};

export const projectPreparationLimitListRead =
  ({
    projectPreparationLimitRepository,
    pendingOperationRepository,
  }: ProjectPreparationLimitListReadDependencies) =>
  async (): Promise<ProjectPreparationLimitList | null> => {
    const list = await projectPreparationLimitRepository.load();
    if (list === null) return null;
    const projects = await Promise.all(
      list.projects.map(async (project) =>
        overlayProjectPreparationLimit(
          project,
          await pendingOperationRepository.listByProject(project.pjcode),
        ),
      ),
    );
    return { ...list, projects };
  };
