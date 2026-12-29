import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import { isConsoleElapsedTimeCommentBody } from './consoleElapsedTimeComment';
import { isAgentComment, TrustedAuthorCheck } from './isAgentComment';
import { extractAgentNameFromReportBody } from './isAgentReportBody';
import { isTdpmNotificationCommentBody } from './isTdpmNotificationCommentBody';
import { isOwnerAnswerComment } from './isOwnerAnswerComment';

export type AgentCommentWakeSkipReason =
  | 'closed'
  | 'pullRequest'
  | 'statusNotTarget'
  | 'dependedIssueUrlSet'
  | 'statusEnteredAtUnknown'
  | 'noAgentCommentAfterOwnerAction';

export type AgentCommentWakeDecision =
  | { kind: 'wake'; triggeringComment: Comment }
  | { kind: 'skip'; reason: AgentCommentWakeSkipReason };

const isOwnerActionComment = (
  comment: Comment,
  isTrustedAuthor: TrustedAuthorCheck,
): boolean =>
  isTrustedAuthor(comment.author) &&
  !isAgentComment(comment, isTrustedAuthor) &&
  (isOwnerAnswerComment(comment, isTrustedAuthor) ||
    isConsoleElapsedTimeCommentBody(comment.content));

const isWakeTriggerComment = (
  comment: Comment,
  issue: Issue,
  isTrustedAuthor: TrustedAuthorCheck,
): boolean =>
  isAgentComment(comment, isTrustedAuthor) &&
  !isTdpmNotificationCommentBody(comment.content) &&
  !(
    issue.agent !== null &&
    extractAgentNameFromReportBody(comment.content) === issue.agent
  );

const latestOwnerActionTimeMsOf = (
  comments: Comment[],
  isTrustedAuthor: TrustedAuthorCheck,
): number | null => {
  const times = comments
    .filter((comment) => isOwnerActionComment(comment, isTrustedAuthor))
    .map((comment) => comment.createdAt.getTime());
  return times.length === 0 ? null : Math.max(...times);
};

export const agentCommentWakeDecisionOf = (params: {
  issue: Issue;
  targetStatusNames: readonly string[];
  comments: Comment[];
  isTrustedAuthor: TrustedAuthorCheck;
}): AgentCommentWakeDecision => {
  const { issue, targetStatusNames, comments, isTrustedAuthor } = params;
  const skip = (
    reason: AgentCommentWakeSkipReason,
  ): AgentCommentWakeDecision => ({ kind: 'skip', reason });
  if (issue.isClosed) return skip('closed');
  if (issue.isPr) return skip('pullRequest');
  if (issue.status === null || !targetStatusNames.includes(issue.status)) {
    return skip('statusNotTarget');
  }
  if (issue.dependedIssueUrls.length > 0) return skip('dependedIssueUrlSet');
  if (!issue.statusEnteredAt) return skip('statusEnteredAtUnknown');

  const thresholdMs = Math.max(
    issue.statusEnteredAt.getTime(),
    latestOwnerActionTimeMsOf(comments, isTrustedAuthor) ??
      Number.NEGATIVE_INFINITY,
  );
  const triggeringComment = comments
    .filter(
      (comment) =>
        comment.createdAt.getTime() > thresholdMs &&
        isWakeTriggerComment(comment, issue, isTrustedAuthor),
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
  if (triggeringComment === undefined) {
    return skip('noAgentCommentAfterOwnerAction');
  }
  return { kind: 'wake', triggeringComment };
};
