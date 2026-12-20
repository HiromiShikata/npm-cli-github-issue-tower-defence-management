import { BULK_OWNER_OK_APPROVAL_COMMENT_HEAD } from './dependencyNotificationCommentHeads';
import { isHumanComment } from './isHumanComment';

export const isOwnerAnswerComment = (
  comment: { author: string; content: string },
  isTrustedAuthor: (author: string) => boolean,
): boolean =>
  isHumanComment(comment, isTrustedAuthor) ||
  (isTrustedAuthor(comment.author) &&
    comment.content.startsWith(BULK_OWNER_OK_APPROVAL_COMMENT_HEAD));
