import {
  AUTO_STATUS_CHECK_MESSAGE_HEAD,
  RATE_LIMIT_SESSION_END_MESSAGE,
} from './autoStatusCheckComments';
import { ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX } from './CreateEstimationIssueUseCase';
import { DEPENDENCY_NOTIFICATION_COMMENT_HEADS } from './dependencyNotificationCommentHeads';
import { isAgentReportBody } from './isAgentReportBody';
import {
  isConsoleElapsedTimeCommentBody,
  stripConsoleElapsedTimeLine,
} from './consoleElapsedTimeComment';

const LEGACY_DISPATCH_REPEATED_COMMENT_HEAD =
  'Next step agent dispatch repeated:';

const MACHINE_GENERATED_COMMENT_HEADS = [
  AUTO_STATUS_CHECK_MESSAGE_HEAD,
  LEGACY_DISPATCH_REPEATED_COMMENT_HEAD,
  ...DEPENDENCY_NOTIFICATION_COMMENT_HEADS,
  RATE_LIMIT_SESSION_END_MESSAGE,
];

export const isHumanComment = (
  comment: { author: string; content: string },
  isTrustedAuthor: (author: string) => boolean,
): boolean => {
  if (!isTrustedAuthor(comment.author)) {
    return true;
  }
  if (isAgentReportBody(comment.content)) {
    return false;
  }
  if (
    isConsoleElapsedTimeCommentBody(comment.content) &&
    stripConsoleElapsedTimeLine(comment.content).trim() === ''
  ) {
    return false;
  }
  if (comment.content.endsWith(ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX)) {
    return false;
  }
  return !MACHINE_GENERATED_COMMENT_HEADS.some((head) =>
    comment.content.startsWith(head),
  );
};
