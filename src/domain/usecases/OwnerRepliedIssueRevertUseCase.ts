import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
} from '../entities/WorkflowStatus';
import {
  OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';
import { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { isAgentComment, TrustedAuthorCheck } from './isAgentComment';
import { isAuthorAuthorizedForAutoStatusCheck } from './isAuthorAuthorizedForAutoStatusCheck';
import { isOwnerAnswerComment } from './isOwnerAnswerComment';
import { issueReactivationTriggerIsPending } from './issueReactivationTriggerIsPending';
import { issueSnapshotStalenessCheck } from './issueSnapshotStalenessCheck';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';

const isOwnerReply = (
  comment: Comment,
  isTrustedAuthor: TrustedAuthorCheck,
): boolean =>
  isTrustedAuthor(comment.author) &&
  !isAgentComment(comment, isTrustedAuthor) &&
  isOwnerAnswerComment(comment, isTrustedAuthor);

const hasOwnerReplyAfterNewestAgentComment = (
  comments: Comment[],
  isTrustedAuthor: TrustedAuthorCheck,
): boolean => {
  const newestAgentComment = comments
    .filter((comment) => isAgentComment(comment, isTrustedAuthor))
    .reduce<Comment | null>(
      (newest, comment) =>
        newest === null ||
        comment.createdAt.getTime() > newest.createdAt.getTime()
          ? comment
          : newest,
      null,
    );
  if (newestAgentComment === null) {
    return false;
  }
  return comments.some(
    (comment) =>
      isOwnerReply(comment, isTrustedAuthor) &&
      comment.createdAt.getTime() > newestAgentComment.createdAt.getTime(),
  );
};

const isOwnerDecisionHoldReleased = (params: {
  issue: Issue;
  comments: Comment[];
  isTrustedAuthor: TrustedAuthorCheck;
  evaluatedAt: Date;
}): boolean => {
  const { issue, comments, isTrustedAuthor, evaluatedAt } = params;
  const latestTriggerComment = comments
    .filter((comment) =>
      comment.content.startsWith(REACTIVATION_TRIGGER_COMMENT_HEAD),
    )
    .reduce<Comment | null>(
      (newest, comment) =>
        newest === null ||
        comment.createdAt.getTime() > newest.createdAt.getTime()
          ? comment
          : newest,
      null,
    );
  if (
    latestTriggerComment === null ||
    !latestTriggerComment.content.includes(
      OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE,
    )
  ) {
    return false;
  }
  const hasAgentCommentAfterTriggerComment = comments.some(
    (comment) =>
      isAgentComment(comment, isTrustedAuthor) &&
      comment.createdAt.getTime() > latestTriggerComment.createdAt.getTime(),
  );
  return (
    !hasAgentCommentAfterTriggerComment &&
    issue.dependedIssueUrls.length === 0 &&
    !issueReactivationTriggerIsPending(issue, evaluatedAt)
  );
};

export class OwnerRepliedIssueRevertUseCase {
  constructor(
    readonly issueRepository: Pick<
      IssueRepository,
      'updateStatus' | 'get' | 'removeIssueFromProjectCache'
    >,
    readonly issueCommentRepository: Pick<
      IssueCommentRepository,
      'getCommentsFromIssue'
    >,
  ) {}

  run = async (params: {
    project: Project;
    issues: Issue[];
    allowedIssueAuthors?: string[] | null;
    evaluatedAt?: Date;
  }): Promise<void> => {
    const { project, allowedIssueAuthors } = params;
    const evaluatedAt = params.evaluatedAt ?? new Date();
    const awaitingWorkspaceStatusOption = project.status.statuses.find(
      (statusOption) => statusOption.name === AWAITING_WORKSPACE_STATUS_NAME,
    );
    if (!awaitingWorkspaceStatusOption) {
      console.error(
        `OwnerRepliedIssueRevertUseCase: status option '${AWAITING_WORKSPACE_STATUS_NAME}' not found in project ${project.url}.`,
      );
      return;
    }
    if (!allowedIssueAuthors || allowedIssueAuthors.length === 0) {
      return;
    }
    const isTrustedAuthor: TrustedAuthorCheck = (author) =>
      isAuthorAuthorizedForAutoStatusCheck(author, allowedIssueAuthors);

    const awaitingOwnerIssues = params.issues.filter(
      (issue) =>
        issue.status === AWAITING_OWNER_STATUS_NAME &&
        !issue.isPr &&
        !issue.isClosed,
    );

    const failures: { issueUrl: string; error: unknown }[] = [];
    for (const issue of awaitingOwnerIssues) {
      try {
        const comments =
          await this.issueCommentRepository.getCommentsFromIssue(issue);
        if (
          !hasOwnerReplyAfterNewestAgentComment(comments, isTrustedAuthor) &&
          !isOwnerDecisionHoldReleased({
            issue,
            comments,
            isTrustedAuthor,
            evaluatedAt,
          })
        ) {
          continue;
        }
        const staleness = await issueSnapshotStalenessCheck({
          issueRepository: this.issueRepository,
          project,
          snapshotIssue: issue,
          checkedFieldNames: ['status'],
          skippedWriteDescription: `the ${AWAITING_WORKSPACE_STATUS_NAME} Status write of an ${AWAITING_OWNER_STATUS_NAME} item the owner replied to`,
        });
        if (staleness.type !== 'current') {
          continue;
        }
        try {
          await this.issueRepository.updateStatus(
            project,
            staleness.liveIssue,
            awaitingWorkspaceStatusOption.id,
          );
        } catch (error) {
          if (error instanceof StaleProjectItemError) {
            console.warn(
              `OwnerRepliedIssueRevertUseCase: project item no longer exists in GitHub, skipping. issueUrl: ${issue.url} itemId: ${error.itemId}`,
            );
            continue;
          }
          throw error;
        }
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
        `OwnerRepliedIssueRevertUseCase: failed to check or revert ${failures.length} ${AWAITING_OWNER_STATUS_NAME} issue(s) for an owner reply: ${failureDescriptions.join(', ')}`,
      );
    }
  };
}
