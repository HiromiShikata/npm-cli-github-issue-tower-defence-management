import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import {
  OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
  OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';
import { isAgentComment, TrustedAuthorCheck } from './isAgentComment';
import { issueReactivationTriggerIsPending } from './issueReactivationTriggerIsPending';

const OWNER_DECISION_HOLD_TRIGGER_COMMENT_LINES = [
  OWNER_DECISION_PENDING_TRIGGER_COMMENT_LINE,
  OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
];

export const issueOwnerDecisionHoldIsReleased = (params: {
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
    !OWNER_DECISION_HOLD_TRIGGER_COMMENT_LINES.some((line) =>
      latestTriggerComment.content.includes(line),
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
