import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { isAuthorAuthorizedForAutoStatusCheck } from './isAuthorAuthorizedForAutoStatusCheck';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { createErrorAggregate } from './isTransientApiError';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';

export class UpdateIssueStatusByLabelUseCase {
  constructor(
    readonly issueRepository: Pick<
      IssueRepository,
      'updateStatus' | 'removeLabel'
    >,
  ) {}

  static readonly STATUS_LABEL_PREFIX = 'status:';

  static normalizeStatus = (status: string): string =>
    status.toLowerCase().replace(/[\s\-_]/g, '');

  run = async (input: {
    project: Project;
    issues: Issue[];
    earlyLaunchedIssueUrls?: ReadonlySet<string>;
    allowedIssueAuthors?: string[] | null;
  }): Promise<void> => {
    const failedIssueDescriptions: string[] = [];
    const failures: unknown[] = [];
    for (const issue of input.issues) {
      const statusLabel = issue.labels.find((label) =>
        label
          .toLowerCase()
          .startsWith(UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX),
      );
      if (!statusLabel) {
        continue;
      }
      const targetStatusName = statusLabel.slice(
        UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX.length,
      );
      const targetStatus = input.project.status.statuses.find(
        (s) =>
          UpdateIssueStatusByLabelUseCase.normalizeStatus(s.name) ===
          UpdateIssueStatusByLabelUseCase.normalizeStatus(targetStatusName),
      );
      if (!targetStatus) {
        if (input.earlyLaunchedIssueUrls?.has(issue.url)) {
          try {
            await this.issueRepository.removeLabel(issue, statusLabel);
          } catch (error) {
            failures.push(error);
            failedIssueDescriptions.push(
              `${issue.url}: Failed to remove label ${statusLabel}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        continue;
      }
      const currentStatusNormalized = issue.status
        ? UpdateIssueStatusByLabelUseCase.normalizeStatus(issue.status)
        : null;
      const targetStatusNormalized =
        UpdateIssueStatusByLabelUseCase.normalizeStatus(targetStatus.name);
      const returnsAwaitingOwnerIssueForNotAllowedAuthor =
        issue.status === AWAITING_OWNER_STATUS_NAME &&
        targetStatus.name === AWAITING_WORKSPACE_STATUS_NAME &&
        !isAuthorAuthorizedForAutoStatusCheck(
          issue.author,
          input.allowedIssueAuthors,
        );
      if (
        currentStatusNormalized !== targetStatusNormalized &&
        !input.earlyLaunchedIssueUrls?.has(issue.url) &&
        !returnsAwaitingOwnerIssueForNotAllowedAuthor
      ) {
        try {
          await this.issueRepository.updateStatus(
            input.project,
            issue,
            targetStatus.id,
          );
          issue.status = targetStatus.name;
        } catch (error) {
          if (error instanceof StaleProjectItemError) {
            console.warn(
              `Skipping stale project item while updating status by label: ${issue.url} (itemId=${error.itemId})`,
            );
            continue;
          }
          failures.push(error);
          failedIssueDescriptions.push(
            `${issue.url}: ${error instanceof Error ? error.message : String(error)}`,
          );
          continue;
        }
      }
      try {
        await this.issueRepository.removeLabel(issue, statusLabel);
      } catch (error) {
        failures.push(error);
        failedIssueDescriptions.push(
          `${issue.url}: Failed to remove label ${statusLabel}: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
    }
    if (failedIssueDescriptions.length > 0) {
      throw createErrorAggregate(
        failures,
        `Failed to update issue status by label for ${failedIssueDescriptions.length} issue(s): ${failedIssueDescriptions.join('; ')}`,
      );
    }
  };
}
