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
import {
  AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS,
  isAgentCommentWakeRateLimited,
} from './agentCommentWakeRateLimit';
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
        !issue.isClosed,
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
        if (decision.kind === 'skip') continue;

        const staleness = await issueSnapshotStalenessCheck({
          issueRepository: this.dependencies.issueRepository,
          project,
          snapshotIssue: issue,
          checkedFieldNames: ['status'],
          skippedWriteDescription: `the ${AWAITING_WORKSPACE_STATUS_NAME} Status write of an item an agent commented on after the owner action`,
        });
        if (staleness.type !== 'current') continue;
        const liveIssue = staleness.liveIssue;
        const wakeLog = this.dependencies.wakeLog;
        const wakeAtMs = (this.dependencies.nowMs ?? Date.now)();
        if (wakeLog) {
          const recentWakeTimesMs = await wakeLog.recentWakeTimesMs(
            liveIssue.url,
            wakeAtMs - AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS,
          );
          if (isAgentCommentWakeRateLimited(recentWakeTimesMs, wakeAtMs)) {
            console.warn(
              `IssueAgentCommentWakeUseCase: ${liveIssue.url} already woke twice within the last hour, not waking it again.`,
            );
            continue;
          }
        }

        const triggeringCommentUrl = commentUrlOf(
          liveIssue,
          decision.triggeringComment,
        );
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
        try {
          await this.dependencies.issueRepository.updateStatus(
            project,
            liveIssue,
            awaitingWorkspaceStatusOption.id,
          );
        } catch (error) {
          if (error instanceof StaleProjectItemError) {
            console.warn(
              `IssueAgentCommentWakeUseCase: project item no longer exists in GitHub, skipping. issueUrl: ${issue.url} itemId: ${error.itemId}`,
            );
            continue;
          }
          throw error;
        }
        if (wakeLog) await wakeLog.recordWake(liveIssue.url, wakeAtMs);
      } catch (error) {
        failures.push({ issueUrl: issue.url, error });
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
