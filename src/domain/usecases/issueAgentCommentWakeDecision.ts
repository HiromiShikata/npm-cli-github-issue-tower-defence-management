import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import { isConsoleElapsedTimeCommentBody } from './consoleElapsedTimeComment';
import { isAgentComment, TrustedAuthorCheck } from './isAgentComment';
import { isOwnerAnswerComment } from './isOwnerAnswerComment';

export type AgentCommentWakeSkipReason =
  | 'closed'
  | 'pullRequest'
  | 'statusNotTarget'
  | 'dependedIssueUrlSet'
  | 'meetingPreparationAndRecord'
  | 'statusEnteredAtUnknown'
  | 'noAgentCommentAfterOwnerAction';

export type AgentCommentWakeDecision =
  | { kind: 'wake'; triggeringComment: Comment }
  | { kind: 'skip'; reason: AgentCommentWakeSkipReason };

const MEETING_PREPARATION_AND_RECORD_TITLE_MARKER = '面談の準備と記録:';

const isOwnerActionComment = (
  comment: Comment,
  isTrustedAuthor: TrustedAuthorCheck,
): boolean =>
  isTrustedAuthor(comment.author) &&
  !isAgentComment(comment, isTrustedAuthor) &&
  (isOwnerAnswerComment(comment, isTrustedAuthor) ||
    isConsoleElapsedTimeCommentBody(comment.content));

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
  if (issue.title.includes(MEETING_PREPARATION_AND_RECORD_TITLE_MARKER)) {
    return skip('meetingPreparationAndRecord');
  }
  if (!issue.statusEnteredAt) return skip('statusEnteredAtUnknown');

  const thresholdMs = Math.max(
    issue.statusEnteredAt.getTime(),
    latestOwnerActionTimeMsOf(comments, isTrustedAuthor) ??
      Number.NEGATIVE_INFINITY,
  );
  const triggeringComment = comments
    .filter(
      (comment) =>
        isAgentComment(comment, isTrustedAuthor) &&
        comment.createdAt.getTime() > thresholdMs,
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
  if (triggeringComment === undefined) {
    return skip('noAgentCommentAfterOwnerAction');
  }
  return { kind: 'wake', triggeringComment };
};
