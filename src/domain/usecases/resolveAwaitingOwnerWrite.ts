import { Comment } from '../entities/Comment';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import {
  isAutoStatusCheckCommentBody,
  isTdpmNotificationCommentBodyExceptBulkOwnerOkApproval,
} from './isTdpmNotificationCommentBody';
import { isAgentReportBody } from './isAgentReportBody';
import { isEmptyElapsedTimeCommentBody } from './consoleElapsedTimeComment';
import { AWAITING_WORKSPACE_STATUS_NAME } from '../entities/WorkflowStatus';

export type AwaitingOwnerWriteDecision =
  | 'writeAwaitingOwner'
  | 'keepAwaitingWorkspace'
  | 'keepAwaitingWorkspaceAfterStatusChanged'
  | 'writeNothingBecauseStatusChanged';

type ResolveAwaitingOwnerWriteRepositories = {
  issueRepository: Pick<IssueRepository, 'get'>;
  issueCommentRepository: Pick<IssueCommentRepository, 'getCommentsFromIssue'>;
};

type ResolveAwaitingOwnerWriteParams = {
  issue: Issue;
  project: Project;
  repositories: ResolveAwaitingOwnerWriteRepositories;
  statusAtRunStart: string | null;
  isTrustedAuthor: (author: string) => boolean;
  decisionReport: Comment | null;
};

const isSendBackComment = (
  comment: Comment,
  anchor: Date | null,
  isTrustedAuthor: (author: string) => boolean,
): boolean =>
  (anchor === null || comment.createdAt > anchor) &&
  isTrustedAuthor(comment.author) &&
  !comment.author.toLowerCase().endsWith('[bot]') &&
  !isAgentReportBody(comment.content) &&
  !isAutoStatusCheckCommentBody(comment.content) &&
  !isTdpmNotificationCommentBodyExceptBulkOwnerOkApproval(comment.content) &&
  !isEmptyElapsedTimeCommentBody(comment.content);

export const resolveAwaitingOwnerWrite = async ({
  issue,
  project,
  repositories,
  statusAtRunStart,
  isTrustedAuthor,
  decisionReport,
}: ResolveAwaitingOwnerWriteParams): Promise<AwaitingOwnerWriteDecision> => {
  const freshComments =
    await repositories.issueCommentRepository.getCommentsFromIssue(issue);
  const freshIssue = await repositories.issueRepository.get(issue.url, project);
  if (freshIssue === null) {
    return 'writeNothingBecauseStatusChanged';
  }
  if (freshIssue.status !== statusAtRunStart) {
    return freshIssue.status === AWAITING_WORKSPACE_STATUS_NAME
      ? 'keepAwaitingWorkspaceAfterStatusChanged'
      : 'writeNothingBecauseStatusChanged';
  }

  const anchor = decisionReport?.createdAt ?? null;
  return freshComments.some((comment) =>
    isSendBackComment(comment, anchor, isTrustedAuthor),
  )
    ? 'keepAwaitingWorkspace'
    : 'writeAwaitingOwner';
};
