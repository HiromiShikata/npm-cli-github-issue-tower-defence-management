import {
  isAutoStatusCheckCommentBody,
  isTdpmNotificationCommentBody,
} from './isTdpmNotificationCommentBody';
import { isAgentReportBody } from './isAgentReportBody';
import {
  isConsoleElapsedTimeCommentBody,
  stripConsoleElapsedTimeLine,
} from './consoleElapsedTimeComment';
import { isInboundTaskCommentBody } from '../services/inboundMessage/inboundTaskComment';

export const isHumanComment = (
  comment: { author: string; content: string },
  isTrustedAuthor: (author: string) => boolean,
): boolean => {
  if (!isTrustedAuthor(comment.author)) {
    return true;
  }
  if (isInboundTaskCommentBody(comment.content)) {
    return false;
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
  return (
    !isAutoStatusCheckCommentBody(comment.content) &&
    !isTdpmNotificationCommentBody(comment.content)
  );
};
