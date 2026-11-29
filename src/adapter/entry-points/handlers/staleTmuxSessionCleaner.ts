import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  DEFAULT_EXCLUDED_STATUS_NAMES,
  DEFAULT_IDLE_THRESHOLD_SECONDS,
  StaleTmuxSessionKillUseCase,
} from '../../../domain/usecases/StaleTmuxSessionKillUseCase';
import { NodeTmuxSessionRepository } from '../../repositories/NodeTmuxSessionRepository';

export type CleanStaleTmuxSessionsParams = {
  project: Project;
  issueRepository: Pick<IssueRepository, 'getAllOpened' | 'get'>;
  localCommandRunner: LocalCommandRunner;
  now: Date;
};

export const cleanStaleTmuxSessions = async (
  params: CleanStaleTmuxSessionsParams,
): Promise<void> => {
  const { project, issueRepository, localCommandRunner, now } = params;
  const useCase = new StaleTmuxSessionKillUseCase(
    issueRepository,
    new NodeTmuxSessionRepository(localCommandRunner),
  );
  await useCase.run({
    project,
    excludedStatusNames: DEFAULT_EXCLUDED_STATUS_NAMES,
    idleThresholdSeconds: DEFAULT_IDLE_THRESHOLD_SECONDS,
    now,
  });
};
