import { isEmptyElapsedTimeCommentBody } from '../../../domain/usecases/consoleElapsedTimeComment';
import { isTdpmNotificationCommentBody } from '../../../domain/usecases/isTdpmNotificationCommentBody';

export const OLDER_COMMENT_PAGE_SIZE = 100;
export const OLDER_COMMENT_MAX_PAGES = 10;

export type CommentPageInfo = {
  startCursor: string | null;
  hasPreviousPage: boolean;
};

export type OlderCommentPage = {
  bodies: string[];
  pageInfo: CommentPageInfo | null;
};

export const hasSummaryCandidateCommentBody = (bodies: string[]): boolean =>
  bodies.some(
    (body) =>
      !isTdpmNotificationCommentBody(body) &&
      !isEmptyElapsedTimeCommentBody(body),
  );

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
    const older: OlderCommentPage = await fetchOlderPage(pageInfo.startCursor);
    bodies = [...older.bodies, ...bodies];
    pageInfo = older.pageInfo;
  }
  return bodies;
};
