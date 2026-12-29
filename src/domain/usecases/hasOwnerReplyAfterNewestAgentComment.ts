import { Comment } from '../entities/Comment';
import { isAgentComment, TrustedAuthorCheck } from './isAgentComment';
import { isOwnerAnswerComment } from './isOwnerAnswerComment';

export const isOwnerReply = (
  comment: Comment,
  isTrustedAuthor: TrustedAuthorCheck,
): boolean =>
  isTrustedAuthor(comment.author) &&
  !isAgentComment(comment, isTrustedAuthor) &&
  isOwnerAnswerComment(comment, isTrustedAuthor);

export const hasOwnerReplyAfterNewestAgentComment = (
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
