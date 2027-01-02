import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_QUALITY_CHECK_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { AGENT_COMMENT_WAKE_COMMENT_HEAD } from './dependencyNotificationCommentHeads';
import { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { TrustedAuthorCheck } from './isAgentComment';
import { isAuthorAuthorizedForAutoStatusCheck } from './isAuthorAuthorizedForAutoStatusCheck';
import {
  agentCommentWakeDecisionOf,
  AgentCommentWakeDecision,
} from './issueAgentCommentWakeDecision';
import { issueSnapshotStalenessCheck } from './issueSnapshotStalenessCheck';
import { AgentCommentWakeLogRepository } from './adapter-interfaces/AgentCommentWakeLogRepository';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';

export const agentCommentWakeTargetStatusNamesOf = (
  project: Project,
): string[] => [
  TODO_STATUS_NAME,
  AWAITING_OWNER_STATUS_NAME,
  ...(project.status.statuses.some(
    (statusOption) => statusOption.name === AWAITING_QUALITY_CHECK_STATUS_NAME,
  )
    ? [AWAITING_QUALITY_CHECK_STATUS_NAME]
    : []),
];

const commentUrlOf = (issue: Issue, comment: Comment): string => {
  if (comment.id === undefined || comment.id === '') {
    throw new Error(
      `IssueAgentCommentWakeUseCase: triggering comment of ${issue.url} has no id`,
    );
  }
  return `${issue.url}#issuecomment-${comment.id}`;
};

const wakeReasonCommentBody = (triggeringCommentUrl: string): string =>
  `${AGENT_COMMENT_WAKE_COMMENT_HEAD}\n\n- ${triggeringCommentUrl}\n\nThe item is set to ${AWAITING_WORKSPACE_STATUS_NAME} so that its assigned agent re-evaluates it and routes it again.`;

const alreadyWokenByTrigger = (
  comments: Comment[],
  triggeringCommentUrl: string,
): boolean =>
  comments.some(
    (comment) =>
      comment.content.startsWith(AGENT_COMMENT_WAKE_COMMENT_HEAD) &&
      comment.content.split('\n').includes(`- ${triggeringCommentUrl}`),
  );

export class IssueAgentCommentWakeUseCase {
  constructor(
    readonly dependencies: {
      issueRepository: Pick<
        IssueRepository,
        | 'updateStatus'
        | 'get'
        | 'removeIssueFromProjectCache'
        | 'clearProjectField'
      >;
      issueCommentRepository: Pick<
        IssueCommentRepository,
        'getCommentsFromIssue' | 'createComment'
      >;
      wakeLog?: AgentCommentWakeLogRepository;
      nowMs?: () => number;
      onRateLimited?: (wake: { issueUrl: string; retryAtMs: number }) => void;
      onCandidateFailed?: (failure: {
        issueUrl: string;
        error: unknown;
      }) => void;
    },
  ) {}

  run = async (params: {
    project: Project;
    issues: Issue[];
    allowedIssueAuthors?: string[] | null;
  }): Promise<void> => {
    const { project, allowedIssueAuthors } = params;
    const awaitingWorkspaceStatusOption = project.status.statuses.find(
      (statusOption) => statusOption.name === AWAITING_WORKSPACE_STATUS_NAME,
    );
    if (!awaitingWorkspaceStatusOption) {
      console.error(
        `IssueAgentCommentWakeUseCase: status option '${AWAITING_WORKSPACE_STATUS_NAME}' not found in project ${project.url}.`,
      );
      return;
    }
    if (!allowedIssueAuthors || allowedIssueAuthors.length === 0) {
      return;
    }
    const isTrustedAuthor: TrustedAuthorCheck = (author) =>
      isAuthorAuthorizedForAutoStatusCheck(author, allowedIssueAuthors);
    const targetStatusNames = agentCommentWakeTargetStatusNamesOf(project);

    const candidates = params.issues.filter(
      (issue) =>
        issue.status !== null &&
        targetStatusNames.includes(issue.status) &&
        !issue.isPr &&
        !issue.isClosed &&
        !(
          issue.status === AWAITING_OWNER_STATUS_NAME &&
          !isTrustedAuthor(issue.author)
        ),
    );

    const failures: { issueUrl: string; error: unknown }[] = [];
    for (const issue of candidates) {
      try {
        const comments =
          await this.dependencies.issueCommentRepository.getCommentsFromIssue(
            issue,
          );
        const decision: AgentCommentWakeDecision = agentCommentWakeDecisionOf({
          issue,
          targetStatusNames,
          comments,
          isTrustedAuthor,
        });
        if (decision.kind === 'skip') {
          if (decision.reason === 'statusEnteredAtUnknown') {
            console.warn(
              `IssueAgentCommentWakeUseCase: skipped ${issue.url} because the time its Status was entered is unknown, so no agent comment wake was checked.`,
            );
          }
          continue;
        }

        const staleness = await issueSnapshotStalenessCheck({
          issueRepository: this.dependencies.issueRepository,
          project,
          snapshotIssue: issue,
          checkedFieldNames: ['status'],
          skippedWriteDescription: `the ${AWAITING_WORKSPACE_STATUS_NAME} Status write of an item an agent commented on after the owner action`,
        });
        if (staleness.type !== 'current') continue;
        const liveIssue = staleness.liveIssue;
        const triggeringCommentUrl = commentUrlOf(
          liveIssue,
          decision.triggeringComment,
        );
        const wakeLog = this.dependencies.wakeLog;
        const wakeClaimKey = {
          issueUrl: liveIssue.url,
          commentKey: triggeringCommentUrl,
        };
        if (wakeLog) {
          const claim = await wakeLog.claimWake({
            ...wakeClaimKey,
            atMs: (this.dependencies.nowMs ?? Date.now)(),
          });
          if (claim.kind === 'alreadyClaimed') continue;
          if (claim.kind === 'rateLimited') {
            console.warn(
              `IssueAgentCommentWakeUseCase: ${liveIssue.url} already woke twice within the last hour, not waking it again before ${new Date(claim.retryAtMs).toISOString()}.`,
            );
            this.dependencies.onRateLimited?.({
              issueUrl: liveIssue.url,
              retryAtMs: claim.retryAtMs,
            });
            continue;
          }
        }

        try {
          if (!alreadyWokenByTrigger(comments, triggeringCommentUrl)) {
            await this.dependencies.issueCommentRepository.createComment(
              liveIssue,
              wakeReasonCommentBody(triggeringCommentUrl),
            );
          }
          if (
            liveIssue.nextActionDate !== null &&
            project.nextActionDate !== null
          ) {
            await this.dependencies.issueRepository.clearProjectField(
              project,
              project.nextActionDate.fieldId,
              liveIssue,
            );
          }
          if (
            liveIssue.nextActionHour !== null &&
            project.nextActionHour !== null
          ) {
            await this.dependencies.issueRepository.clearProjectField(
              project,
              project.nextActionHour.fieldId,
              liveIssue,
            );
          }
          await this.dependencies.issueRepository.updateStatus(
            project,
            liveIssue,
            awaitingWorkspaceStatusOption.id,
          );
        } catch (error) {
          if (wakeLog) await wakeLog.releaseWake(wakeClaimKey);
          if (error instanceof StaleProjectItemError) {
            console.warn(
              `IssueAgentCommentWakeUseCase: project item no longer exists in GitHub, skipping. issueUrl: ${issue.url} itemId: ${error.itemId}`,
            );
            continue;
          }
          throw error;
        }
      } catch (error) {
        const failure = { issueUrl: issue.url, error };
        failures.push(failure);
        this.dependencies.onCandidateFailed?.(failure);
      }
    }
    if (failures.length > 0) {
      const failureDescriptions = failures.map(
        (failure) =>
          `${failure.issueUrl} (${failure.error instanceof Error ? failure.error.message : String(failure.error)})`,
      );
      throw new AggregateError(
        failures.map((failure) => failure.error),
        `IssueAgentCommentWakeUseCase: failed to wake ${failures.length} issue(s) on an agent comment: ${failureDescriptions.join(', ')}`,
      );
    }
  };
}
