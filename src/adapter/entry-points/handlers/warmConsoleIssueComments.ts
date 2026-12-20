import type { Issue } from '../../../domain/entities/Issue';
import type {
  IssueComment,
  IssueRepository,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';

type ConsoleWarmIssue = Pick<Issue, 'url' | 'updatedAt'> &
  Partial<
    Pick<Issue, 'commentCount' | 'lastCommentId' | 'lastCommentUpdatedAt'>
  >;

export const warmConsoleIssueComments = async (
  issues: readonly ConsoleWarmIssue[],
  repository: Pick<IssueRepository, 'getIssueOrPullRequestComments'>,
  reportFailure: (message: string) => void = (message) =>
    console.error(message),
): Promise<
  Record<
    string,
    {
      comments: readonly IssueComment[];
      commentCount: number;
      lastCommentId: number | null;
      lastCommentUpdatedAt: string | null;
      commentsComplete: boolean;
    }
  >
> => {
  const result: Record<
    string,
    {
      comments: readonly IssueComment[];
      commentCount: number;
      lastCommentId: number | null;
      lastCommentUpdatedAt: string | null;
      commentsComplete: boolean;
    }
  > = {};
  for (const issue of issues) {
    try {
      const comments = await repository.getIssueOrPullRequestComments(
        issue.url,
        { issueUpdatedAt: issue.updatedAt ?? undefined },
      );
      result[issue.url] = {
        comments,
        commentCount: issue.commentCount ?? comments.length,
        lastCommentId: issue.lastCommentId ?? null,
        lastCommentUpdatedAt: issue.lastCommentUpdatedAt?.toISOString() ?? null,
        commentsComplete:
          comments.length === (issue.commentCount ?? comments.length),
      };
    } catch (error) {
      reportFailure(
        `Failed to read the comments of ${issue.url} for the console sync; it is marked incomplete: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      result[issue.url] = {
        comments: [],
        commentCount: issue.commentCount ?? 0,
        lastCommentId: issue.lastCommentId ?? null,
        lastCommentUpdatedAt: issue.lastCommentUpdatedAt?.toISOString() ?? null,
        commentsComplete: false,
      };
    }
  }
  return result;
};
