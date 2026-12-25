import { isProjectPreparationLimitListSyncDue } from '../domain/ProjectPreparationLimit';
import type { Clock } from './adapter-interface/clock';
import type { LocalProjectPreparationLimitRepository } from './adapter-interface/localProjectPreparationLimitRepository';
import type { ProjectPreparationLimitGateway } from './adapter-interface/projectPreparationLimitGateway';

export type ProjectPreparationLimitSyncDependencies = {
  projectPreparationLimitRepository: LocalProjectPreparationLimitRepository;
  projectPreparationLimitGateway: ProjectPreparationLimitGateway;
  clock: Clock;
};

export type ProjectPreparationLimitSyncInput = {
  trigger: 'whenDue' | 'forced';
};

export type ProjectPreparationLimitSyncResult =
  | { kind: 'skipped' }
  | { kind: 'synced'; projectCount: number }
  | { kind: 'notReached' };

export const projectPreparationLimitSync =
  ({
    projectPreparationLimitRepository,
    projectPreparationLimitGateway,
    clock,
  }: ProjectPreparationLimitSyncDependencies) =>
  async ({
    trigger,
  }: ProjectPreparationLimitSyncInput): Promise<ProjectPreparationLimitSyncResult> => {
    const heldList = await projectPreparationLimitRepository.load();
    if (
      trigger === 'whenDue' &&
      !isProjectPreparationLimitListSyncDue(heldList, clock.now())
    )
      return { kind: 'skipped' };
    const result =
      await projectPreparationLimitGateway.readProjectPreparationLimits();
    if (result.kind === 'notReached') return result;
    await projectPreparationLimitRepository.save({
      projects: result.projects,
      syncedAt: clock.now(),
    });
    return { kind: 'synced', projectCount: result.projects.length };
  };
