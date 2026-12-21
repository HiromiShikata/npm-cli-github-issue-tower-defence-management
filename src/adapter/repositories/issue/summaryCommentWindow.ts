import { isEmptyElapsedTimeCommentBody } from '../../../domain/usecases/consoleElapsedTimeComment';
import { isTdpmNotificationCommentBody } from '../../../domain/usecases/isTdpmNotificationCommentBody';

export const OLDER_COMMENT_PAGE_SIZE = 100;
export const OLDER_COMMENT_MAX_PAGES = 5;

export type CommentPageInfo = {
  startCursor: string | null;
  hasPreviousPage: boolean;
};

export type OlderCommentPage = {
  bodies: string[];
  pageInfo: CommentPageInfo | null;
};

// A body can be the row summary only when it is neither a TDPM notice nor an
// empty elapsed-time record. The summary is the newest such body.
export const hasSummaryCandidateCommentBody = (bodies: string[]): boolean =>
  bodies.some(
    (body) =>
      !isTdpmNotificationCommentBody(body) &&
      !isEmptyElapsedTimeCommentBody(body),
  );

// Widens the recent-comment window backwards only while it holds no summary
// candidate, so the summary is the newest candidate comment of the item. The
// number of extra pages is bounded by OLDER_COMMENT_MAX_PAGES; the common case
// (a candidate within the recent window) makes no extra request.
export const widenSummaryCommentWindow = async (
  recentBodies: string[],
  recentPageInfo: CommentPageInfo | undefined,
  fetchOlderPage: (before: string) => Promise<OlderCommentPage>,
): Promise<string[]> => {
  let bodies = recentBodies;
  let pageInfo: CommentPageInfo | null | undefined = recentPageInfo;
  for (let page = 0; page < OLDER_COMMENT_MAX_PAGES; page++) {
    if (
      pageInfo === null ||
      pageInfo === undefined ||
      !pageInfo.hasPreviousPage ||
      pageInfo.startCursor === null ||
      hasSummaryCandidateCommentBody(bodies)
    ) {
      break;
    }
    const older = await fetchOlderPage(pageInfo.startCursor);
    bodies = [...older.bodies, ...bodies];
    pageInfo = older.pageInfo;
  }
  return bodies;
};
