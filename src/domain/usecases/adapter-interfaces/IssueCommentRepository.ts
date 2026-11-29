import type { Comment } from '../../entities/Comment';
import type { Issue } from '../../entities/Issue';

export interface IssueCommentRepository {
  getCommentsFromIssue(issue: Issue): Promise<Comment[]>;
  createComment(issue: Issue, commentContent: string): Promise<void>;
  updateComment(
    issue: Issue,
    commentId: string,
    commentContent: string,
  ): Promise<void>;
}
