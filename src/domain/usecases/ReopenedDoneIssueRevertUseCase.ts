import type { Issue } from '../entities/Issue';
import type { Project } from '../entities/Project';
import {
  AWAITING_WORKSPACE_STATUS_NAME,
  DONE_STATUS_NAME,
} from '../entities/WorkflowStatus';
import type { IssueRepository } from './adapter-interfaces/IssueRepository';
import { issueSnapshotStalenessCheck } from './issueSnapshotStalenessCheck';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';

export class ReopenedDoneIssueRevertUseCase {
  constructor(
    private readonly issueRepository: Pick<
      IssueRepository,
      'updateStatus' | 'get' | 'removeIssueFromProjectCache'
    >,
  ) {}

  run = async (params: {
    project: Project;
    issues: Issue[];
  }): Promise<number> => {
    const awaitingWorkspaceStatusOption = params.project.status.statuses.find(
      (s) => s.name === AWAITING_WORKSPACE_STATUS_NAME,
    );
    if (!awaitingWorkspaceStatusOption) {
      console.error(
        `Awaiting Workspace status option '${AWAITING_WORKSPACE_STATUS_NAME}' not found in project.`,
      );
      return 0;
    }

    const itemsToRevert = params.issues.filter(
      (issue) =>
        issue.status === DONE_STATUS_NAME &&
        issue.stateReason === 'REOPENED' &&
        !issue.isPr,
    );

    let revertedCount = 0;
    const errors: unknown[] = [];
    for (const issue of itemsToRevert) {
      try {
        const staleness = await issueSnapshotStalenessCheck({
          issueRepository: this.issueRepository,
          project: params.project,
          snapshotIssue: issue,
          checkedFieldNames: ['status', 'stateReason'],
          skippedWriteDescription: `the ${AWAITING_WORKSPACE_STATUS_NAME} Status write of a reopened ${DONE_STATUS_NAME} item`,
        });
        if (staleness.type !== 'current') {
          continue;
        }
        try {
          await this.issueRepository.updateStatus(
            params.project,
            staleness.liveIssue,
            awaitingWorkspaceStatusOption.id,
          );
        } catch (error) {
          if (error instanceof StaleProjectItemError) {
            console.warn(
              `ReopenedDoneIssueRevertUseCase: project item no longer exists in GitHub, skipping. issueUrl: ${issue.url} itemId: ${error.itemId}`,
            );
            continue;
          }
          throw error;
        }
        revertedCount++;
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        `Failed to revert ${errors.length} issue(s) from ${DONE_STATUS_NAME} to ${AWAITING_WORKSPACE_STATUS_NAME}`,
      );
    }
    return revertedCount;
  };
}
