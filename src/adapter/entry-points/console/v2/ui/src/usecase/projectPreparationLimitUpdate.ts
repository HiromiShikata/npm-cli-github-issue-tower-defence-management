import type { Clock } from './adapter-interface/clock';
import type { LocalPendingOperationRepository } from './adapter-interface/localPendingOperationRepository';

export type ProjectPreparationLimitChange = {
  operationId: string;
  pjcode: string;
  maximumPreparingIssuesCount: number;
};

export type ProjectPreparationLimitUpdateDependencies = {
  pendingOperationRepository: LocalPendingOperationRepository;
  clock: Clock;
};

export const projectPreparationLimitUpdate =
  ({
    pendingOperationRepository,
    clock,
  }: ProjectPreparationLimitUpdateDependencies) =>
  async (changes: ProjectPreparationLimitChange[]): Promise<void> => {
    for (const change of changes) {
      await pendingOperationRepository.save(change.pjcode, {
        operationId: change.operationId,
        kind: 'ProjectMaximumPreparingIssues',
        projectItemId: null,
        value: {
          maximumPreparingIssuesCount: change.maximumPreparingIssuesCount,
        },
        state: 'Queued',
        attemptCount: 0,
        rejectionReason: null,
        rejectedAt: null,
        createdAt: clock.now(),
      });
    }
  };
