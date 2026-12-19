import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import {
  BulkDecisionListItem,
  parseBulkDecisionList,
} from './bulkDecisionListParser';
import { BULK_OWNER_OK_APPROVAL_COMMENT_HEAD } from './dependencyNotificationCommentHeads';
import { isHumanComment } from './isHumanComment';
import {
  CONSOLE_ELAPSED_TIME_MARKER,
  stripConsoleElapsedTimeLine,
} from './consoleElapsedTimeComment';

const WORK_ISSUE_TITLE_PATTERN = /^\d{8}作業$/;
const AGENT_COMMENT_PREFIX = 'From: :robot:';
const STATUS_WRITE_ATTEMPT_COUNT = 3;
const OK_AND_CLOSE_ACTION_PATTERN = /"action":"ok_and_close"/;

export type BulkOkApprovalIssueRepository = Pick<
  IssueRepository,
  | 'getIssueOrPullRequestState'
  | 'getIssueOrPullRequestComments'
  | 'createCommentByUrl'
  | 'get'
  | 'updateStatus'
>;

export type BulkOkApprovalOutcome =
  | { issueUrl: string; kind: 'skipped'; reason: SkipReason }
  | {
      issueUrl: string;
      kind: 'approved';
      commentPosted: boolean;
      statusChange:
        | 'moved-to-awaiting-workspace'
        | 'not-awaiting-owner'
        | 'not-on-any-board';
    }
  | { issueUrl: string; kind: 'failed'; error: string };

type SkipReason = 'closed' | 'already-approved' | 'owner-commented';

type WorkComment = {
  id: number;
  author: string;
  body: string;
  createdAt: Date;
};

const commentUrl = (issueUrl: string, comment: WorkComment): string =>
  `${issueUrl}#issuecomment-${comment.id}`;

const isOkAndCloseComment = (comment: WorkComment): boolean =>
  comment.body.includes(CONSOLE_ELAPSED_TIME_MARKER) &&
  OK_AND_CLOSE_ACTION_PATTERN.test(comment.body) &&
  stripConsoleElapsedTimeLine(comment.body).trim().toLowerCase() === 'ok';

const findOkAndCloseCommentIndex = (comments: WorkComment[]): number => {
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const stripped = stripConsoleElapsedTimeLine(comments[index].body).trim();
    if (
      stripped === '' &&
      comments[index].body.includes(CONSOLE_ELAPSED_TIME_MARKER)
    ) {
      continue;
    }
    return isOkAndCloseComment(comments[index]) ? index : -1;
  }
  return -1;
};

const findListCommentIndex = (
  comments: WorkComment[],
  okIndex: number,
): number => {
  for (let index = okIndex - 1; index >= 0; index -= 1) {
    if (
      comments[index].body.startsWith(AGENT_COMMENT_PREFIX) &&
      parseBulkDecisionList(comments[index].body).length > 0
    ) {
      return index;
    }
  }
  return -1;
};

const isOwnerComment = (comment: WorkComment): boolean =>
  !comment.body.trimStart().startsWith(AGENT_COMMENT_PREFIX) &&
  isHumanComment({ author: comment.author, content: comment.body }, () => true);

const findLastIndex = <T>(
  values: T[],
  predicate: (value: T) => boolean,
): number => {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (predicate(values[index])) {
      return index;
    }
  }
  return -1;
};

const isOwnApprovalCommentFollowedOnlyByNotifications = (
  comments: WorkComment[],
  approvalIndex: number,
): boolean =>
  comments[approvalIndex].body.startsWith(
    BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
  ) &&
  comments
    .slice(approvalIndex + 1)
    .every(
      (comment) =>
        !comment.body.trimStart().startsWith(AGENT_COMMENT_PREFIX) &&
        !isOwnerComment(comment),
    );

const formatApprovalComment = (params: {
  workIssueUrl: string;
  okCommentUrl: string;
  okCommentCreatedAt: Date;
  listCommentUrl: string;
  item: BulkDecisionListItem;
}): string => {
  const decisionLines = params.item.decisions.flatMap((decision) => [
    `- 判断 ${decision.decisionNumber}: ${decision.decisionText}`,
    `  - 承認された選択肢: \`${decision.approvedOptionName}\``,
  ]);
  return [
    BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
    `- オーナーの ok のコメントです（${params.okCommentCreatedAt.toISOString()}）。`,
    `  - ${params.okCommentUrl}`,
    '- 一括の判断依頼のコメントです。',
    `  - ${params.listCommentUrl}`,
    ...decisionLines,
    '',
    `オーナーが ${params.workIssueUrl} の一括の判断依頼に ok と答えたため、上の各判断は、一覧に並べた最も割合の高い選択肢で承認されたものとして扱ってください。`,
  ].join('\n');
};

export class BulkOkApprovalPropagationUseCase {
  constructor(
    private readonly logError: (message: string, error: unknown) => void,
  ) {}

  run = async (params: {
    workIssueUrl: string;
    workIssueRepository: BulkOkApprovalIssueRepository;
    projects: Project[];
    resolveIssueRepository: (issueUrl: string) => BulkOkApprovalIssueRepository;
  }): Promise<BulkOkApprovalOutcome[]> => {
    const { workIssueUrl, workIssueRepository } = params;
    const workIssueState =
      await workIssueRepository.getIssueOrPullRequestState(workIssueUrl);
    if (
      workIssueState.isPullRequest ||
      !WORK_ISSUE_TITLE_PATTERN.test(workIssueState.title)
    ) {
      return [];
    }
    const comments =
      await workIssueRepository.getIssueOrPullRequestComments(workIssueUrl);
    const okIndex = findOkAndCloseCommentIndex(comments);
    if (okIndex < 0) {
      return [];
    }
    const listIndex = findListCommentIndex(comments, okIndex);
    if (listIndex < 0) {
      return [];
    }
    const okComment = comments[okIndex];
    const listComment = comments[listIndex];
    const items = parseBulkDecisionList(listComment.body);
    const outcomes: BulkOkApprovalOutcome[] = [];
    for (const item of items) {
      try {
        outcomes.push(
          await this.approveItem({
            ...params,
            item,
            okCommentUrl: commentUrl(workIssueUrl, okComment),
            okCommentCreatedAt: okComment.createdAt,
            listCommentUrl: commentUrl(workIssueUrl, listComment),
            listCommentCreatedAt: listComment.createdAt,
          }),
        );
      } catch (error) {
        this.logError(
          `bulk ok approval failed for ${item.issueUrl} from ${workIssueUrl}`,
          error,
        );
        outcomes.push({
          issueUrl: item.issueUrl,
          kind: 'failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return outcomes;
  };

  private approveItem = async (params: {
    workIssueUrl: string;
    projects: Project[];
    resolveIssueRepository: (issueUrl: string) => BulkOkApprovalIssueRepository;
    item: BulkDecisionListItem;
    okCommentUrl: string;
    okCommentCreatedAt: Date;
    listCommentUrl: string;
    listCommentCreatedAt: Date;
  }): Promise<BulkOkApprovalOutcome> => {
    const { item } = params;
    const repository = params.resolveIssueRepository(item.issueUrl);
    const state = await repository.getIssueOrPullRequestState(item.issueUrl);
    if (state.state.toLowerCase() === 'closed') {
      return { issueUrl: item.issueUrl, kind: 'skipped', reason: 'closed' };
    }
    const targetComments = await repository.getIssueOrPullRequestComments(
      item.issueUrl,
    );
    const priorApprovalIndex = findLastIndex(targetComments, (c) =>
      c.body.includes(params.okCommentUrl),
    );
    if (priorApprovalIndex >= 0) {
      if (
        !isOwnApprovalCommentFollowedOnlyByNotifications(
          targetComments,
          priorApprovalIndex,
        )
      ) {
        return {
          issueUrl: item.issueUrl,
          kind: 'skipped',
          reason: 'already-approved',
        };
      }
      const statusChange = await this.moveAwaitingOwnerToAwaitingWorkspace(
        repository,
        params.projects,
        item.issueUrl,
      );
      if (statusChange !== 'moved-to-awaiting-workspace') {
        return {
          issueUrl: item.issueUrl,
          kind: 'skipped',
          reason: 'already-approved',
        };
      }
      return {
        issueUrl: item.issueUrl,
        kind: 'approved',
        commentPosted: false,
        statusChange,
      };
    }
    if (
      targetComments.some(
        (c) => c.createdAt > params.listCommentCreatedAt && isOwnerComment(c),
      )
    ) {
      return {
        issueUrl: item.issueUrl,
        kind: 'skipped',
        reason: 'owner-commented',
      };
    }
    await repository.createCommentByUrl(
      item.issueUrl,
      formatApprovalComment({
        workIssueUrl: params.workIssueUrl,
        okCommentUrl: params.okCommentUrl,
        okCommentCreatedAt: params.okCommentCreatedAt,
        listCommentUrl: params.listCommentUrl,
        item,
      }),
    );
    const statusChange = await this.moveAwaitingOwnerToAwaitingWorkspace(
      repository,
      params.projects,
      item.issueUrl,
    );
    return {
      issueUrl: item.issueUrl,
      kind: 'approved',
      commentPosted: true,
      statusChange,
    };
  };

  private writeStatusWithRetry = async (
    repository: BulkOkApprovalIssueRepository,
    project: Project,
    issue: Issue,
    statusId: string,
  ): Promise<void> => {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= STATUS_WRITE_ATTEMPT_COUNT; attempt += 1) {
      try {
        await repository.updateStatus(project, issue, statusId);
        const readBack = await repository.get(issue.url, project);
        if (
          readBack !== null &&
          readBack.status?.toLowerCase() ===
            AWAITING_WORKSPACE_STATUS_NAME.toLowerCase()
        ) {
          return;
        }
        lastError = new Error(
          `status read-back for ${issue.url} is ${readBack?.status ?? 'null'}, expected ${AWAITING_WORKSPACE_STATUS_NAME}`,
        );
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  };

  private moveAwaitingOwnerToAwaitingWorkspace = async (
    repository: BulkOkApprovalIssueRepository,
    projects: Project[],
    issueUrl: string,
  ): Promise<
    'moved-to-awaiting-workspace' | 'not-awaiting-owner' | 'not-on-any-board'
  > => {
    let foundOnProject = false;
    let movedToAwaitingWorkspace = false;
    for (const project of projects) {
      const issue = await repository.get(issueUrl, project);
      if (issue === null) {
        continue;
      }
      foundOnProject = true;
      if (!isAwaitingOwner(issue)) {
        continue;
      }
      const targetStatus = project.status.statuses.find(
        (option) =>
          option.name.toLowerCase() ===
          AWAITING_WORKSPACE_STATUS_NAME.toLowerCase(),
      );
      if (targetStatus === undefined) {
        throw new Error(
          `status option "${AWAITING_WORKSPACE_STATUS_NAME}" not found in project ${project.id}`,
        );
      }
      await this.writeStatusWithRetry(
        repository,
        project,
        issue,
        targetStatus.id,
      );
      movedToAwaitingWorkspace = true;
    }
    return movedToAwaitingWorkspace
      ? 'moved-to-awaiting-workspace'
      : foundOnProject
        ? 'not-awaiting-owner'
        : 'not-on-any-board';
  };
}

const isAwaitingOwner = (issue: Issue): boolean =>
  issue.status?.toLowerCase() === AWAITING_OWNER_STATUS_NAME.toLowerCase();
