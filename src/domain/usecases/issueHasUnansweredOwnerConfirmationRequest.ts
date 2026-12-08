import { Comment } from '../entities/Comment';
import { extractNeedOwnerConfirmationOrApproval } from './extractNeedOwnerConfirmationOrApproval';
import { findLastAgentReport } from './findLastAgentReport';
import {
  isConsoleElapsedTimeCommentBody,
  stripConsoleElapsedTimeLine,
} from './consoleElapsedTimeComment';
import { DEPENDENCY_NOTIFICATION_COMMENT_HEADS } from './dependencyNotificationCommentHeads';

const isTdpmNotificationComment = (
  comment: Comment,
  isTrustedAuthor: (author: string) => boolean,
): boolean =>
  isTrustedAuthor(comment.author) &&
  DEPENDENCY_NOTIFICATION_COMMENT_HEADS.some((head) =>
    comment.content.startsWith(head),
  );

export const issueHasUnansweredOwnerConfirmationRequest = (
  comments: Comment[],
  isTrustedAuthor: (author: string) => boolean,
  agentFieldValue: string | null,
): boolean => {
  const lastAgentReport = findLastAgentReport(
    comments,
    isTrustedAuthor,
    agentFieldValue,
  );
  if (lastAgentReport === null) {
    return false;
  }
  if (!extractNeedOwnerConfirmationOrApproval(lastAgentReport.content)) {
    return false;
  }
  const lastRelevantComment = [...comments]
    .reverse()
    .find(
      (comment) =>
        !(
          isConsoleElapsedTimeCommentBody(comment.content) &&
          stripConsoleElapsedTimeLine(comment.content).trim() === ''
        ) && !isTdpmNotificationComment(comment, isTrustedAuthor),
    );
  return lastRelevantComment === lastAgentReport;
};
