import type { Comment } from '../entities/Comment';
import type { IssueComment } from './adapter-interfaces/IssueRepository';
import { isAgentComment, type TrustedAuthorCheck } from './isAgentComment';
import { isOwnerAnswerComment } from './isOwnerAnswerComment';

export const AW_PRIORITY_DISPATCH_ENV_NAME = 'AW_PRIORITY_DISPATCH';

const toComment = (comment: IssueComment): Comment => ({
  author: comment.author,
  content: comment.body,
  createdAt: comment.createdAt,
  updatedAt: comment.createdAt,
});

const newestOf = (comments: readonly Comment[]): Comment | null =>
  comments.reduce<Comment | null>(
    (newest, comment) =>
      newest === null || comment.createdAt > newest.createdAt
        ? comment
        : newest,
    null,
  );

/**
 * Returns the time of the owner's reply when the newest comment of the item, ignoring the
 * comments TDPM writes by itself, is an owner reply that is newer than the item's latest
 * agent comment. Returns null otherwise.
 */
export const ownerReplyTimeOf = (
  comments: readonly IssueComment[],
  isTrustedAuthor: TrustedAuthorCheck,
): Date | null => {
  const converted = comments.map(toComment);
  const isAgent = (comment: Comment): boolean =>
    isAgentComment(comment, isTrustedAuthor);
  const isTdpmWritten = (comment: Comment): boolean =>
    !isAgent(comment) &&
    isTrustedAuthor(comment.author) &&
    !isOwnerAnswerComment(comment, isTrustedAuthor);

  const newest = newestOf(converted.filter((c) => !isTdpmWritten(c)));
  if (newest === null) {
    return null;
  }
  if (isAgent(newest) || !isTrustedAuthor(newest.author)) {
    return null;
  }
  if (!isOwnerAnswerComment(newest, isTrustedAuthor)) {
    return null;
  }
  const latestAgent = newestOf(converted.filter(isAgent));
  if (latestAgent !== null && newest.createdAt <= latestAgent.createdAt) {
    return null;
  }
  return newest.createdAt;
};

/**
 * Stable reordering: items whose owner reply is found come first, oldest reply first;
 * every other item keeps its existing relative order.
 */
export const orderOwnerRepliedFirst = <T extends { url: string }>(
  items: readonly T[],
  ownerReplyTimeByUrl: ReadonlyMap<string, Date>,
): T[] => {
  const replied = items
    .filter((item) => ownerReplyTimeByUrl.has(item.url))
    .sort(
      (a, b) =>
        (ownerReplyTimeByUrl.get(a.url)?.getTime() ?? 0) -
        (ownerReplyTimeByUrl.get(b.url)?.getTime() ?? 0),
    );
  const repliedUrls = new Set(replied.map((item) => item.url));
  return [...replied, ...items.filter((item) => !repliedUrls.has(item.url))];
};
