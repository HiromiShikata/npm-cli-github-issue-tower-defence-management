import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import { WebhookRepository } from './adapter-interfaces/WebhookRepository';
import { ConsoleTabsRepository } from './adapter-interfaces/ConsoleTabsRepository';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  DISABLED_STATUS_NAME,
  DONE_STATUS_NAME,
  FAILED_PREPARATION_STATUS_NAME,
  ICEBOX_STATUS_NAME,
  IN_TMUX_STATUS_NAME,
  PREPARATION_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../entities/WorkflowStatus';
import {
  IssueRejectionEvaluator,
  PrRejectedReasonType,
} from './IssueRejectionEvaluator';
import { ChangeTargetPullRequestApprover } from './ChangeTargetPullRequestApprover';
import { resolveLabelsNotRequiringPullRequest } from './resolveLabelsNotRequiringPullRequest';
import { Issue } from '../entities/Issue';
import { Comment } from '../entities/Comment';
import { Project } from '../entities/Project';
import {
  CloseIssueAsRequest,
  extractCloseIssueAs,
} from './extractCloseIssueAs';
import { CloseIssueAsRequestApplier } from './CloseIssueAsRequestApplier';
import { extractNeedOwnerConfirmationOrApproval } from './extractNeedOwnerConfirmationOrApproval';
import { extractWorkflowError } from './extractWorkflowError';
import {
  findLastAgentReport,
  findLastAgentReportPostedSince,
  TRIAGER_AGENT_NAME,
} from './findLastAgentReport';
import { issueHasUnansweredOwnerConfirmationRequest } from './issueHasUnansweredOwnerConfirmationRequest';
import { issueOwnerDecisionHoldIsReleased } from './issueOwnerDecisionHoldIsReleased';
import { isSilentDispatchAllowedByIssueBody } from './isSilentDispatchAllowedByIssueBody';
import {
  RATE_LIMIT_SESSION_END_MESSAGE,
  SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
} from './autoStatusCheckComments';

import { isAgentReportBodyFromAgent } from './isAgentReportBody';
import {
  INVALID_DEPENDED_ISSUE_URL_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE_HEAD,
  OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';
import { isGitHubIssueUrl } from './isGitHubIssueUrl';
import { TrustedAuthorCheck } from './isAgentComment';
import { resolveAwaitingOwnerWrite } from './resolveAwaitingOwnerWrite';
import { isOwnerAnswerComment } from './isOwnerAnswerComment';
import { stripConsoleElapsedTimeLine } from './consoleElapsedTimeComment';
import {
  issueReactivationTriggerIsPending,
  issueReactivationTriggerStartOfTomorrow,
} from './issueReactivationTriggerIsPending';
import {
  DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP,
  NO_REPORT_REDISPATCH_COUNT_PREFIX,
  resolveDispatchRepetition,
} from './resolveDispatchRepetition';
import {
  apiErrorTokenLineOf,
  failureCycleBoundaryAt,
  lastDispatchEndTokenFingerprintOf,
  nextDispatchFailureOf,
} from './countConsecutiveDispatchFailures';
import { NO_STORY_STORY_NAME } from '../entities/RequiredProjectField';
import { isAuthorAuthorizedForAutoStatusCheck } from './isAuthorAuthorizedForAutoStatusCheck';
import {
  commentCreateWithDedupRetry,
  Sleep,
  realSleep,
} from '../services/commentCreateWithDedupRetry';
import { patchConsoleTab } from './console/patchConsoleTab';

export class IssueNotFoundError extends Error {
  constructor(issueUrl: string) {
    super(`Issue not found: ${issueUrl}`);
    this.name = 'IssueNotFoundError';
  }
}
export class IllegalIssueStatusError extends Error {
  constructor(
    issueUrl: string,
    currentStatus: string | null,
    expectedStatus: string | null,
  ) {
    super(
      `Illegal issue status for ${issueUrl}: expected ${expectedStatus}, but got ${currentStatus}`,
    );
    this.name = 'IllegalIssueStatusError';
  }
}
export class RepositoryArchivedError extends Error {
  constructor(org: string, repo: string) {
    super(`Repository ${org}/${repo} is archived and cannot be written to`);
    this.name = 'RepositoryArchivedError';
  }
}
type RejectedReasonType =
  | 'NO_REPORT_FROM_AGENT_BOT'
  | 'STORY_SET_WITH_EMPTY_BODY'
  | PrRejectedReasonType;
type NotifyFinishedIssuePreparationParams = {
  projectUrl: string;
  issueUrl: string;
  thresholdForAutoReject: number;
  thresholdForDispatchLoop?: number;
  workflowBlockerResolvedWebhookUrl: string | null;
  allowedIssueAuthors?: string[] | null;
  labelsAsLlmAgentName?: string[] | null;
  labelsNotRequiringPullRequest?: string[] | null;
  changeTargetPathAliases?: Record<string, string> | null;
  agents?: string[] | null;
  missingAgentName?: string | null;
  sessionErrorLine?: string | null;
  manager?: string | null;
  developerAgentNames?: string[] | null;
  defaultAgentName?: string | null;
  deferPreparation?: boolean | null;
  rateLimitRejected?: boolean | null;
  promptTooLongOnResume?: boolean | null;
  moveToFailedPreparation?: boolean | null;
  sessionEndedWithoutCompletingTurn?: boolean | null;
  sessionTerminatedBySignal?: boolean | null;
  tdpmReportingRepository?: string | null;
  projectName?: string | null;
  dispatchStartedAt?: Date | null;
  noWorkerAdmitted?: boolean | null;
  apiErrorEnded?: boolean | null;
  readDispatchTokenFingerprint?: (() => string | null) | null;
  resetFailureStreakAfterMove?: (() => Promise<void>) | null;
};

const parseOrgRepo = (
  repository: string | null,
): { owner: string; repo: string } | null => {
  if (!repository) {
    return null;
  }
  const slashIndex = repository.indexOf('/');
  if (slashIndex <= 0 || slashIndex === repository.length - 1) {
    return null;
  }
  if (repository.indexOf('/', slashIndex + 1) !== -1) {
    return null;
  }
  return {
    owner: repository.slice(0, slashIndex),
    repo: repository.slice(slashIndex + 1),
  };
};

export class NotifyFinishedIssuePreparationUseCase {
  private readonly issueRejectionEvaluator: IssueRejectionEvaluator;
  private readonly changeTargetPullRequestApprover: ChangeTargetPullRequestApprover;
  private readonly closeIssueAsRequestApplier: CloseIssueAsRequestApplier;

  constructor(
    private readonly projectRepository: Pick<
      ProjectRepository,
      'getByUrl' | 'updateStoryList'
    >,
    private readonly issueRepository: Pick<
      IssueRepository,
      | 'get'
      | 'update'
      | 'updateStatus'
      | 'updateLabels'
      | 'getOrCreateLabel'
      | 'findRelatedOpenPRs'
      | 'getStoryObjectMap'
      | 'getOpenPullRequest'
      | 'getPullRequestChangedFilePaths'
      | 'approvePullRequest'
      | 'requestChangesWithInlineComment'
      | 'setDependedIssueUrl'
      | 'searchIssue'
      | 'createNewIssue'
      | 'createCommentByUrl'
      | 'getIssueOrPullRequestComments'
      | 'updateNextActionDate'
      | 'updateStory'
      | 'addIssueToProject'
      | 'getIssueByUrl'
      | 'updateStoryByProjectItemId'
      | 'getLatestReopenedEventAt'
      | 'getIssueBodyEditHistory'
      | 'closeIssueByUrl'
    >,
    private readonly issueCommentRepository: Pick<
      IssueCommentRepository,
      'getCommentsFromIssue' | 'createComment' | 'updateComment'
    >,
    private readonly webhookRepository: Pick<
      WebhookRepository,
      'sendGetRequest'
    >,
    private readonly consoleTabsRepository?: ConsoleTabsRepository | null,
    private readonly sleep: Sleep = realSleep,
  ) {
    this.issueRejectionEvaluator = new IssueRejectionEvaluator(issueRepository);
    this.changeTargetPullRequestApprover = new ChangeTargetPullRequestApprover(
      issueRepository,
    );
    this.closeIssueAsRequestApplier = new CloseIssueAsRequestApplier(
      issueRepository,
    );
  }

  run = async (params: NotifyFinishedIssuePreparationParams): Promise<void> => {
    try {
      await this.runInternal(params);
    } catch (e) {
      if (e instanceof RepositoryArchivedError) {
        console.warn(`notifyFinishedIssuePreparation skipped: ${e.message}`);
        return;
      }
      throw e;
    }
  };

  private runInternal = async (
    params: NotifyFinishedIssuePreparationParams,
  ): Promise<void> => {
    const project = await this.projectRepository.getByUrl(params.projectUrl);

    const awaitingWorkspaceStatusOption = project.status.statuses.find(
      (s) => s.name === AWAITING_WORKSPACE_STATUS_NAME,
    );
    if (!awaitingWorkspaceStatusOption) {
      console.error(
        `Awaiting workspace status option '${AWAITING_WORKSPACE_STATUS_NAME}' not found in project.`,
      );
      return;
    }
    const awaitingOwnerStatusOption = project.status.statuses.find(
      (s) => s.name === AWAITING_OWNER_STATUS_NAME,
    );
    if (!awaitingOwnerStatusOption) {
      console.error(
        `Awaiting owner status option '${AWAITING_OWNER_STATUS_NAME}' not found in project.`,
      );
      return;
    }
    const failedPreparationStatusOption = project.status.statuses.find(
      (s) => s.name === FAILED_PREPARATION_STATUS_NAME,
    );
    if (!failedPreparationStatusOption) {
      console.error(
        `Failed preparation status option '${FAILED_PREPARATION_STATUS_NAME}' not found in project.`,
      );
      return;
    }

    const issue = await this.issueRepository.get(params.issueUrl, project);

    if (!issue) {
      console.warn(
        `notifyFinishedIssuePreparation skipped: issue ${params.issueUrl} not found on project ${params.projectUrl}`,
      );
      return;
    }

    if (issue.isPr) {
      console.warn(
        `notifyFinishedIssuePreparation skipped: ${params.issueUrl} is a pull request, not a standalone task card`,
      );
      return;
    }
    const apiErrorTokenLine = apiErrorTokenLineOf(
      params.apiErrorEnded === true && params.readDispatchTokenFingerprint
        ? params.readDispatchTokenFingerprint()
        : null,
    );
    const writeApiErrorEndComment = async (): Promise<void> => {
      if (apiErrorTokenLine !== '') {
        await this.issueCommentRepository.createComment(
          issue,
          `Auto Status Check: API_ERROR_END${apiErrorTokenLine}`,
        );
      }
    };

    const statusAtRunStart = issue.status;

    const isTrustedAuthor = (author: string): boolean =>
      isAuthorAuthorizedForAutoStatusCheck(author, params.allowedIssueAuthors);

    if (params.moveToFailedPreparation) {
      await this.handleConsecutiveFailureMaxReached(
        issue,
        project,
        failedPreparationStatusOption,
        awaitingWorkspaceStatusOption,
        await this.isReactivationTriggerPending(issue, project),
        params.sessionErrorLine ?? null,
        apiErrorTokenLine,
        await this.failureCycleBoundaryOf(issue, isTrustedAuthor),
        params.resetFailureStreakAfterMove ?? null,
      );
      return;
    }

    if (params.deferPreparation) {
      await this.handleTransientFailureDeferral(
        issue,
        project,
        statusAtRunStart,
        awaitingWorkspaceStatusOption,
        awaitingOwnerStatusOption,
        await this.isReactivationTriggerPending(issue, project),
        isTrustedAuthor,
        params.sessionErrorLine ?? null,
        apiErrorTokenLine,
      );
      return;
    }

    if (params.rateLimitRejected) {
      await this.handleRateLimitRejected(
        issue,
        project,
        statusAtRunStart,
        awaitingWorkspaceStatusOption,
        awaitingOwnerStatusOption,
        await this.isReactivationTriggerPending(issue, project),
        isTrustedAuthor,
        apiErrorTokenLine,
      );
      return;
    }

    if (params.promptTooLongOnResume) {
      await this.handlePromptTooLongOnResume(
        issue,
        project,
        statusAtRunStart,
        awaitingWorkspaceStatusOption,
        awaitingOwnerStatusOption,
        await this.isReactivationTriggerPending(issue, project),
        isTrustedAuthor,
        apiErrorTokenLine,
      );
      return;
    }

    if (issue.status === DONE_STATUS_NAME) {
      console.log(
        `notifyFinishedIssuePreparation skipped: issue ${params.issueUrl} is already Done`,
      );
      await writeApiErrorEndComment();
      return;
    } else if (issue.status === AWAITING_WORKSPACE_STATUS_NAME) {
      console.log(
        `notifyFinishedIssuePreparation skipped: issue ${params.issueUrl} is already Awaiting Workspace`,
      );
      await writeApiErrorEndComment();
      return;
    } else if (issue.status === TODO_STATUS_NAME) {
      console.log(
        `notifyFinishedIssuePreparation skipped: issue ${params.issueUrl} is in Todo by human`,
      );
      await writeApiErrorEndComment();
      return;
    } else if (issue.status === ICEBOX_STATUS_NAME) {
      console.log(
        `notifyFinishedIssuePreparation skipped: issue ${params.issueUrl} is in Icebox`,
      );
      await writeApiErrorEndComment();
      return;
    } else if (issue.status === AWAITING_OWNER_STATUS_NAME) {
      const ownerCheckComments =
        await this.issueCommentRepository.getCommentsFromIssue(issue);
      const isTrustedAuthorForOwnerCheck = (author: string): boolean =>
        isAuthorAuthorizedForAutoStatusCheck(
          author,
          params.allowedIssueAuthors,
        );
      const lastOwnerCheckComment = [...ownerCheckComments]
        .reverse()
        .find(
          (comment) =>
            stripConsoleElapsedTimeLine(comment.content).trim().length > 0,
        );
      if (
        isTrustedAuthorForOwnerCheck(issue.author) &&
        lastOwnerCheckComment &&
        isTrustedAuthorForOwnerCheck(lastOwnerCheckComment.author) &&
        isOwnerAnswerComment(
          lastOwnerCheckComment,
          isTrustedAuthorForOwnerCheck,
        )
      ) {
        issue.status = AWAITING_WORKSPACE_STATUS_NAME;
        await this.issueRepository.update(issue, project);
        await this.issueRepository.updateStatus(
          project,
          issue,
          awaitingWorkspaceStatusOption.id,
        );
        await this.patchConsoleTab(issue);
        await writeApiErrorEndComment();
        return;
      }
      console.log(
        `notifyFinishedIssuePreparation skipped: issue ${params.issueUrl} is already Awaiting Owner`,
      );
      await writeApiErrorEndComment();
      return;
    } else if (issue.status === DISABLED_STATUS_NAME) {
      console.log(
        `notifyFinishedIssuePreparation skipped: issue ${params.issueUrl} is Disabled`,
      );
      await writeApiErrorEndComment();
      return;
    } else if (issue.status === IN_TMUX_STATUS_NAME) {
      console.log(
        `notifyFinishedIssuePreparation skipped: issue ${params.issueUrl} is In Tmux by human; the owner is operating it directly in a terminal session`,
      );
      await writeApiErrorEndComment();
      return;
    } else if (issue.status === FAILED_PREPARATION_STATUS_NAME) {
      console.log(
        `notifyFinishedIssuePreparation skipped: issue ${params.issueUrl} is already Failed Preparation`,
      );
      await writeApiErrorEndComment();
      return;
    } else if (issue.status !== PREPARATION_STATUS_NAME) {
      throw new IllegalIssueStatusError(
        params.issueUrl,
        issue.status,
        PREPARATION_STATUS_NAME,
      );
    }

    const reportingTarget = parseOrgRepo(
      params.tdpmReportingRepository ?? null,
    );
    if (params.tdpmReportingRepository && !reportingTarget) {
      console.warn(
        `tdpmReportingRepository "${params.tdpmReportingRepository}" is not a valid "owner/repo" string; falling back to product repository`,
      );
    }

    if (params.missingAgentName) {
      await this.handleMissingAgentDefinition(
        issue,
        project,
        awaitingWorkspaceStatusOption,
        params.missingAgentName,
        params.sessionErrorLine ?? null,
        params.manager ?? null,
        reportingTarget,
        params.projectName ?? null,
      );
      await writeApiErrorEndComment();
      return;
    }

    if (await this.isReactivationTriggerPending(issue, project)) {
      const invalidDependedIssueUrls = issue.dependedIssueUrls.filter(
        (url) => !isGitHubIssueUrl(url),
      );
      const isOwnerDecisionPending = await this.hasPendingOwnerDecision(
        issue,
        params.dispatchStartedAt ?? null,
        isTrustedAuthor,
      );
      issue.status = AWAITING_WORKSPACE_STATUS_NAME;
      await this.issueRepository.update(issue, project);
      await this.issueRepository.updateStatus(
        project,
        issue,
        awaitingWorkspaceStatusOption.id,
      );
      await this.patchConsoleTab(issue);
      const addedLines = [
        ...(invalidDependedIssueUrls.length > 0
          ? [
              `${INVALID_DEPENDED_ISSUE_URL_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE_HEAD} ${invalidDependedIssueUrls.join(', ')}`,
            ]
          : []),
        ...(isOwnerDecisionPending
          ? [
              OWNER_DECISION_PENDING_KEPT_AWAITING_WORKSPACE_TRIGGER_COMMENT_LINE,
            ]
          : []),
      ];
      if (issue.dependedIssueUrls.length > 0 && addedLines.length === 0) {
        console.log(this.formatReactivationTriggerMessage(issue));
      } else {
        await this.createCommentWithDedup(
          issue,
          [this.formatReactivationTriggerMessage(issue), ...addedLines].join(
            '\n',
          ),
        );
      }
      await writeApiErrorEndComment();
      return;
    }

    const comments =
      await this.issueCommentRepository.getCommentsFromIssue(issue);
    const latestReopenedAt =
      await this.issueRepository.getLatestReopenedEventAt(issue);

    const dispatchStartedAt = params.dispatchStartedAt ?? null;
    const strictAgentReport = findLastAgentReportPostedSince(
      comments,
      isTrustedAuthor,
      dispatchStartedAt,
      issue.agent,
    );
    const triagerAgentReport = findLastAgentReportPostedSince(
      comments,
      isTrustedAuthor,
      dispatchStartedAt,
      TRIAGER_AGENT_NAME,
    );
    const lastAgentReport = strictAgentReport ?? triagerAgentReport;
    const workflowError = lastAgentReport
      ? extractWorkflowError(lastAgentReport.content)
      : null;
    const needOwnerConfirmationOrApproval = lastAgentReport
      ? extractNeedOwnerConfirmationOrApproval(lastAgentReport.content)
      : false;
    const closeIssueAsRequest: CloseIssueAsRequest = lastAgentReport
      ? extractCloseIssueAs(lastAgentReport.content)
      : { kind: 'notRequested' };
    const isCloseIssueAsOverriddenByReportRouting =
      workflowError !== null || needOwnerConfirmationOrApproval;
    if (
      closeIssueAsRequest.kind === 'requested' &&
      !isCloseIssueAsOverriddenByReportRouting
    ) {
      const closeIssueAsRequestApplication =
        await this.closeIssueAsRequestApplier.apply({
          issue,
          project,
          projectUrl: params.projectUrl,
          stateReason: closeIssueAsRequest.stateReason,
        });
      if (closeIssueAsRequestApplication === 'issueClosedAndStatusSetToDone') {
        issue.status = DONE_STATUS_NAME;
        await this.issueRepository.update(issue, project);
        await this.patchConsoleTab(issue);
        await writeApiErrorEndComment();
        return;
      }
      if (closeIssueAsRequestApplication === 'issueClosedWithStatusUnchanged') {
        await writeApiErrorEndComment();
        return;
      }
    }
    const ciFailingPrUrl = await this.resolveLinkedPrWithCiFailure(
      issue,
      params.developerAgentNames ?? null,
    );
    if (ciFailingPrUrl !== null) {
      issue.status = AWAITING_WORKSPACE_STATUS_NAME;
      await this.issueRepository.update(issue, project);
      await this.issueRepository.updateStatus(
        project,
        issue,
        awaitingWorkspaceStatusOption.id,
      );
      await this.patchConsoleTab(issue);
      await this.setDependedIssueUrlForAllOpenPRs(
        issue,
        params.issueUrl,
        project,
      );
      await this.createCommentWithDedup(
        issue,
        `Auto Status Check: REJECTED\n- ANY_CI_JOB_FAILED_OR_IN_PROGRESS: ${ciFailingPrUrl}${apiErrorTokenLine}`,
      );
      return;
    }

    const { rejections, approvedPrUrl } = await this.collectRejections(
      issue,
      lastAgentReport,
      resolveLabelsNotRequiringPullRequest(params),
      params.developerAgentNames,
    );

    const rejectionStatusMessage =
      rejections.length > 0
        ? `Auto Status Check: REJECTED\n${rejections.map((r) => `- ${r.detail}`).join('\n')}`
        : 'Auto Status Check: APPROVED';

    const hasNoReportRejection = rejections.some(
      (r) => r.type === 'NO_REPORT_FROM_AGENT_BOT',
    );
    if (hasNoReportRejection && params.noWorkerAdmitted === true) {
      issue.status = AWAITING_WORKSPACE_STATUS_NAME;
      console.log(
        `notifyFinishedIssuePreparation: no worker was admitted; returned to Awaiting Workspace without counting a missing report: ${params.issueUrl}`,
      );
      await this.issueRepository.update(issue, project);
      await this.issueRepository.updateStatus(
        project,
        issue,
        awaitingWorkspaceStatusOption.id,
      );
      await this.patchConsoleTab(issue);
      await writeApiErrorEndComment();
      return;
    }
    if (
      workflowError === null &&
      params.noWorkerAdmitted !== true &&
      issueHasUnansweredOwnerConfirmationRequest(
        comments,
        isTrustedAuthor,
        issue.agent,
      ) &&
      !issueOwnerDecisionHoldIsReleased({
        issue,
        comments,
        isTrustedAuthor,
        evaluatedAt: new Date(),
      })
    ) {
      if (
        !(await this.writeAwaitingOwnerStatus(
          project,
          issue,
          awaitingWorkspaceStatusOption,
          awaitingOwnerStatusOption,
          statusAtRunStart,
          isTrustedAuthor,
          lastAgentReport,
          apiErrorTokenLine,
        ))
      ) {
        return;
      }
      await this.patchConsoleTab(issue);
      return;
    }
    const failureContext = {
      comments,
      isTrustedAuthor,
      latestReopenedAt,
    };
    const movesToFailedPreparation = async (
      transitionComment: string,
      dependOnOpenPullRequests: boolean,
    ): Promise<void> => {
      issue.status = FAILED_PREPARATION_STATUS_NAME;
      await this.issueRepository.update(issue, project);
      await this.issueRepository.updateStatus(
        project,
        issue,
        failedPreparationStatusOption.id,
      );
      await this.patchConsoleTab(issue);
      if (dependOnOpenPullRequests) {
        await this.setDependedIssueUrlForAllOpenPRs(
          issue,
          params.issueUrl,
          project,
        );
      }
      await this.createCommentWithDedup(
        issue,
        transitionComment,
        failureCycleBoundaryAt(failureContext),
      );
      await this.sendWorkflowBlockerNotification(
        params.issueUrl,
        params.workflowBlockerResolvedWebhookUrl,
        project,
      );
    };

    const resolveRepetition = (): ReturnType<
      typeof resolveDispatchRepetition
    > =>
      resolveDispatchRepetition({
        agentFieldValue: issue.agent,
        currentDispatchHasNoReportRejection: hasNoReportRejection,
        comments,
        isTrustedAuthor,
        thresholdForAutoReject: params.thresholdForAutoReject,
        thresholdForDispatchLoop:
          params.thresholdForDispatchLoop ??
          DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP,
        dependedIssueUrls: issue.dependedIssueUrls,
        latestReopenedAt,
        sessionEndedWithoutCompletingTurn:
          params.sessionEndedWithoutCompletingTurn ?? false,
      });
    const escalateRepetitionCeiling = async (
      repetition: ReturnType<typeof resolveDispatchRepetition>,
    ): Promise<boolean> => {
      if (repetition.type === 'escalateSilentRedispatch') {
        issue.status = FAILED_PREPARATION_STATUS_NAME;
        await this.issueRepository.update(issue, project);
        await this.issueRepository.updateStatus(
          project,
          issue,
          failedPreparationStatusOption.id,
        );
        await this.patchConsoleTab(issue);
        await this.createCommentWithDedup(
          issue,
          `${repetition.comment}${apiErrorTokenLine}`,
        );
        await this.sendWorkflowBlockerNotification(
          params.issueUrl,
          params.workflowBlockerResolvedWebhookUrl,
          project,
        );
        return true;
      }
      if (repetition.type === 'escalateReportingLoop') {
        issue.status = FAILED_PREPARATION_STATUS_NAME;
        await this.issueRepository.update(issue, project);
        await this.issueRepository.updateStatus(
          project,
          issue,
          failedPreparationStatusOption.id,
        );
        await this.patchConsoleTab(issue);
        await this.createCommentWithDedup(
          issue,
          `${repetition.comment}${apiErrorTokenLine}`,
        );
        return true;
      }
      if (repetition.type === 'escalateDispatchLoop') {
        issue.status = FAILED_PREPARATION_STATUS_NAME;
        await this.issueRepository.update(issue, project);
        await this.issueRepository.updateStatus(
          project,
          issue,
          failedPreparationStatusOption.id,
        );
        await this.patchConsoleTab(issue);
        await this.createCommentWithDedup(
          issue,
          `${repetition.comment}${apiErrorTokenLine}`,
        );
        await this.sendWorkflowBlockerNotification(
          params.issueUrl,
          params.workflowBlockerResolvedWebhookUrl,
          project,
        );
        return true;
      }

      return false;
    };

    if (
      params.sessionTerminatedBySignal === true &&
      workflowError === null &&
      lastAgentReport === null
    ) {
      const interruptedFailure = nextDispatchFailureOf(
        failureContext,
        'interrupted',
      );
      if (interruptedFailure.count >= params.thresholdForAutoReject) {
        await movesToFailedPreparation(
          `${SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE}\n\nSession ended before completing its turn for ${interruptedFailure.count} consecutive dispatches. Moved to Failed Preparation.${apiErrorTokenLine}`,
          false,
        );
        return;
      }
      if (await escalateRepetitionCeiling(resolveRepetition())) {
        return;
      }
      issue.status = AWAITING_WORKSPACE_STATUS_NAME;
      await this.issueRepository.update(issue, project);
      await this.issueRepository.updateStatus(
        project,
        issue,
        awaitingWorkspaceStatusOption.id,
      );
      await this.patchConsoleTab(issue);
      await this.createCommentWithDedup(
        issue,
        `${SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE}${apiErrorTokenLine}`,
        params.dispatchStartedAt ?? null,
      );
      return;
    }
    if (hasNoReportRejection) {
      const noReportFailure = nextDispatchFailureOf(failureContext, 'noReport');
      const thisDispatchCount = noReportFailure.count;
      if (thisDispatchCount >= params.thresholdForAutoReject) {
        await movesToFailedPreparation(
          `Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT\n\nSession ended without a completion comment for ${thisDispatchCount} consecutive dispatches. Moved to Failed Preparation.${apiErrorTokenLine}`,
          false,
        );
        return;
      }
      await this.createCommentWithDedup(
        issue,
        `${NO_REPORT_REDISPATCH_COUNT_PREFIX}${thisDispatchCount}/${params.thresholdForAutoReject}\n\nNo completion comment was posted. Dispatch ${thisDispatchCount} of ${params.thresholdForAutoReject} before escalation.${apiErrorTokenLine}`,
      );
    }

    const rejectedFailure =
      rejections.length > 0
        ? nextDispatchFailureOf(failureContext, 'rejected')
        : null;
    const rejectionCarryLine =
      apiErrorTokenLine !== ''
        ? apiErrorTokenLine
        : rejectedFailure !== null && rejectedFailure.mergedIntoPrevious
          ? apiErrorTokenLineOf(lastDispatchEndTokenFingerprintOf(comments))
          : '';
    if (
      rejectedFailure !== null &&
      rejectedFailure.count >= params.thresholdForAutoReject
    ) {
      await movesToFailedPreparation(
        `${rejectionStatusMessage}\n\nFailed to pass the check automatically for ${params.thresholdForAutoReject} times${rejectionCarryLine}`,
        true,
      );
      return;
    }

    const repetition = resolveRepetition();
    if (await escalateRepetitionCeiling(repetition)) {
      return;
    }
    if (repetition.type === 'sessionInterruptedBeforeCompletion') {
      const interruptedFailure = nextDispatchFailureOf(
        failureContext,
        'interrupted',
      );
      if (interruptedFailure.count >= params.thresholdForAutoReject) {
        await movesToFailedPreparation(
          `${SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE}\n\nSession ended before completing its turn for ${interruptedFailure.count} consecutive dispatches. Moved to Failed Preparation.${apiErrorTokenLine}`,
          false,
        );
        return;
      }
      if (
        params.sessionTerminatedBySignal === true &&
        workflowError === null &&
        !needOwnerConfirmationOrApproval
      ) {
        issue.status = AWAITING_WORKSPACE_STATUS_NAME;
        await this.issueRepository.update(issue, project);
        await this.issueRepository.updateStatus(
          project,
          issue,
          awaitingWorkspaceStatusOption.id,
        );
        await this.patchConsoleTab(issue);
      }
      await this.createCommentWithDedup(
        issue,
        `${repetition.comment}${apiErrorTokenLine}`,
        params.dispatchStartedAt ?? null,
      );
      return;
    }

    if (workflowError !== null) {
      issue.status = FAILED_PREPARATION_STATUS_NAME;
      await this.issueRepository.update(issue, project);
      await this.issueRepository.updateStatus(
        project,
        issue,
        failedPreparationStatusOption.id,
      );
      await this.patchConsoleTab(issue);
      await this.setDependedIssueUrlForAllOpenPRs(
        issue,
        params.issueUrl,
        project,
      );
      await this.createCommentWithDedup(
        issue,
        `Workflow error: ${workflowError}`,
      );
      await writeApiErrorEndComment();
      await this.sendWorkflowBlockerNotification(
        params.issueUrl,
        params.workflowBlockerResolvedWebhookUrl,
        project,
      );
      return;
    }

    if (needOwnerConfirmationOrApproval) {
      if (
        !(await this.writeAwaitingOwnerStatus(
          project,
          issue,
          awaitingWorkspaceStatusOption,
          awaitingOwnerStatusOption,
          statusAtRunStart,
          isTrustedAuthor,
          lastAgentReport,
          apiErrorTokenLine,
        ))
      ) {
        return;
      }
      await this.patchConsoleTab(issue);
      return;
    }

    if (closeIssueAsRequest.kind === 'invalidValue') {
      issue.status = AWAITING_WORKSPACE_STATUS_NAME;
      await this.issueRepository.update(issue, project);
      await this.issueRepository.updateStatus(
        project,
        issue,
        awaitingWorkspaceStatusOption.id,
      );
      await this.patchConsoleTab(issue);
      await this.createCommentWithDedup(
        issue,
        `Invalid closeIssueAs value ${closeIssueAsRequest.receivedValueJson}: allowed values are "completed" and "not_planned". The issue was not closed.`,
      );
      await writeApiErrorEndComment();
      return;
    }

    if (rejections.length <= 0) {
      const effectiveDeveloperAgentNames = params.developerAgentNames ?? [];
      const isNonDeveloperTask =
        issue.agent !== null &&
        !effectiveDeveloperAgentNames.includes(issue.agent);
      if (isNonDeveloperTask) {
        issue.status = AWAITING_WORKSPACE_STATUS_NAME;
        await this.issueRepository.update(issue, project);
        await this.issueRepository.updateStatus(
          project,
          issue,
          awaitingWorkspaceStatusOption.id,
        );
        await this.patchConsoleTab(issue);
        if (apiErrorTokenLine !== '') {
          await this.createCommentWithDedup(
            issue,
            `Auto Status Check: APPROVED${apiErrorTokenLine}`,
          );
        }
        return;
      }
      await this.changeTargetPullRequestApprover.approveIfConfined(
        issue.labels,
        approvedPrUrl,
        params.changeTargetPathAliases,
      );
      if (
        !(await this.writeAwaitingOwnerStatus(
          project,
          issue,
          awaitingWorkspaceStatusOption,
          awaitingOwnerStatusOption,
          statusAtRunStart,
          isTrustedAuthor,
          lastAgentReport,
          apiErrorTokenLine,
        ))
      ) {
        return;
      }
      await this.patchConsoleTab(issue);
      await this.setDependedIssueUrlForAllOpenPRs(
        issue,
        params.issueUrl,
        project,
      );
      await this.sendWorkflowBlockerNotification(
        params.issueUrl,
        params.workflowBlockerResolvedWebhookUrl,
        project,
      );
      return;
    }

    issue.status = AWAITING_WORKSPACE_STATUS_NAME;
    await this.issueRepository.update(issue, project);
    await this.issueRepository.updateStatus(
      project,
      issue,
      awaitingWorkspaceStatusOption.id,
    );
    await this.patchConsoleTab(issue);

    await this.setDependedIssueUrlForAllOpenPRs(
      issue,
      params.issueUrl,
      project,
    );

    await this.createCommentWithDedup(
      issue,
      `${rejectionStatusMessage}${rejectionCarryLine}`,
    );
  };

  private handleConsecutiveFailureMaxReached = async (
    issue: Issue,
    project: Project,
    failedPreparationStatusOption: { id: string },
    awaitingWorkspaceStatusOption: { id: string },
    isTriggerPending: boolean,
    sessionErrorLine: string | null,
    apiErrorTokenLine: string,
    dedupSince: Date | null,
    resetFailureStreakAfterMove: (() => Promise<void>) | null,
  ): Promise<void> => {
    const targetStatusOption = isTriggerPending
      ? awaitingWorkspaceStatusOption
      : failedPreparationStatusOption;
    issue.status = isTriggerPending
      ? AWAITING_WORKSPACE_STATUS_NAME
      : FAILED_PREPARATION_STATUS_NAME;
    await this.issueRepository.update(issue, project);
    await this.issueRepository.updateStatus(
      project,
      issue,
      targetStatusOption.id,
    );
    if (resetFailureStreakAfterMove) {
      await resetFailureStreakAfterMove();
    }
    await this.patchConsoleTab(issue);
    await this.createCommentWithDedup(
      issue,
      isTriggerPending
        ? `Preparation reached the consecutive failure threshold; kept in Awaiting Workspace because a reactivation trigger is set.\nSession stop reason: ${sessionErrorLine ?? '(not captured)'}${apiErrorTokenLine}`
        : `Preparation moved to Failed Preparation after reaching the consecutive failure threshold.\nSession stop reason: ${sessionErrorLine ?? '(not captured)'}${apiErrorTokenLine}`,
      dedupSince,
    );
  };

  private handleTransientFailureDeferral = async (
    issue: Issue,
    project: Project,
    statusAtRunStart: string | null,
    awaitingWorkspaceStatusOption: { id: string },
    awaitingOwnerStatusOption: { id: string },
    isTriggerPending: boolean,
    isTrustedAuthor: (author: string) => boolean,
    sessionErrorLine: string | null,
    apiErrorTokenLine: string,
  ): Promise<void> => {
    const comments =
      await this.issueCommentRepository.getCommentsFromIssue(issue);
    if (
      !isTriggerPending &&
      issueHasUnansweredOwnerConfirmationRequest(
        comments,
        isTrustedAuthor,
        issue.agent,
      ) &&
      !issueOwnerDecisionHoldIsReleased({
        issue,
        comments,
        isTrustedAuthor,
        evaluatedAt: new Date(),
      })
    ) {
      if (
        !(await this.writeAwaitingOwnerStatus(
          project,
          issue,
          awaitingWorkspaceStatusOption,
          awaitingOwnerStatusOption,
          statusAtRunStart,
          isTrustedAuthor,
          findLastAgentReport<Comment>(comments, isTrustedAuthor, issue.agent),
          apiErrorTokenLine,
        ))
      ) {
        return;
      }
      await this.patchConsoleTab(issue);
      return;
    }
    const tomorrow = issueReactivationTriggerStartOfTomorrow(new Date());
    if (!isTriggerPending) {
      await this.issueRepository.updateNextActionDate(
        issue.url,
        project,
        tomorrow,
      );
    }
    issue.status = AWAITING_WORKSPACE_STATUS_NAME;
    await this.issueRepository.update(issue, project);
    await this.issueRepository.updateStatus(
      project,
      issue,
      awaitingWorkspaceStatusOption.id,
    );
    await this.patchConsoleTab(issue);
    if (apiErrorTokenLine !== '') {
      await this.createCommentWithDedup(
        issue,
        `Auto Status Check: DEFERRED_TRANSIENT_FAILURE${apiErrorTokenLine}`,
      );
    }
    console.log(
      `Preparation deferred due to transient failure; item reactivates from ${tomorrow.toISOString().split('T')[0]}\nSession stop reason: ${sessionErrorLine ?? '(not captured)'}`,
    );
  };

  private handleRateLimitRejected = async (
    issue: Issue,
    project: Project,
    statusAtRunStart: string | null,
    awaitingWorkspaceStatusOption: { id: string },
    awaitingOwnerStatusOption: { id: string },
    isTriggerPending: boolean,
    isTrustedAuthor: (author: string) => boolean,
    apiErrorTokenLine: string,
  ): Promise<void> => {
    const comments =
      await this.issueCommentRepository.getCommentsFromIssue(issue);
    if (
      !isTriggerPending &&
      issueHasUnansweredOwnerConfirmationRequest(
        comments,
        isTrustedAuthor,
        issue.agent,
      ) &&
      !issueOwnerDecisionHoldIsReleased({
        issue,
        comments,
        isTrustedAuthor,
        evaluatedAt: new Date(),
      })
    ) {
      if (
        !(await this.writeAwaitingOwnerStatus(
          project,
          issue,
          awaitingWorkspaceStatusOption,
          awaitingOwnerStatusOption,
          statusAtRunStart,
          isTrustedAuthor,
          findLastAgentReport<Comment>(comments, isTrustedAuthor, issue.agent),
          apiErrorTokenLine,
        ))
      ) {
        return;
      }
      await this.patchConsoleTab(issue);
      return;
    }
    issue.status = AWAITING_WORKSPACE_STATUS_NAME;
    await this.issueRepository.update(issue, project);
    await this.issueRepository.updateStatus(
      project,
      issue,
      awaitingWorkspaceStatusOption.id,
    );
    await this.patchConsoleTab(issue);
    await this.issueCommentRepository.createComment(
      issue,
      `${RATE_LIMIT_SESSION_END_MESSAGE}${apiErrorTokenLine}`,
    );
  };

  private handlePromptTooLongOnResume = async (
    issue: Issue,
    project: Project,
    statusAtRunStart: string | null,
    awaitingWorkspaceStatusOption: { id: string },
    awaitingOwnerStatusOption: { id: string },
    isTriggerPending: boolean,
    isTrustedAuthor: (author: string) => boolean,
    apiErrorTokenLine: string,
  ): Promise<void> => {
    const comments =
      await this.issueCommentRepository.getCommentsFromIssue(issue);
    if (
      !isTriggerPending &&
      issueHasUnansweredOwnerConfirmationRequest(
        comments,
        isTrustedAuthor,
        issue.agent,
      ) &&
      !issueOwnerDecisionHoldIsReleased({
        issue,
        comments,
        isTrustedAuthor,
        evaluatedAt: new Date(),
      })
    ) {
      if (
        !(await this.writeAwaitingOwnerStatus(
          project,
          issue,
          awaitingWorkspaceStatusOption,
          awaitingOwnerStatusOption,
          statusAtRunStart,
          isTrustedAuthor,
          findLastAgentReport<Comment>(comments, isTrustedAuthor, issue.agent),
          apiErrorTokenLine,
        ))
      ) {
        return;
      }
      await this.patchConsoleTab(issue);
      return;
    }
    issue.status = AWAITING_WORKSPACE_STATUS_NAME;
    await this.issueRepository.update(issue, project);
    await this.issueRepository.updateStatus(
      project,
      issue,
      awaitingWorkspaceStatusOption.id,
    );
    await this.patchConsoleTab(issue);
    await this.issueCommentRepository.createComment(
      issue,
      'Session ended because the resumed conversation exceeded the model prompt length limit; returning to Awaiting Workspace without incrementing the consecutive-no-report counter.',
    );
  };

  private handleMissingAgentDefinition = async (
    issue: Issue,
    project: Project,
    awaitingWorkspaceStatusOption: { id: string },
    missingAgentName: string,
    sessionErrorLine: string | null,
    manager: string | null,
    reportingTarget: { owner: string; repo: string } | null,
    projectName: string | null,
  ): Promise<void> => {
    const taskIssueTitle = `Register missing agent definition: ${missingAgentName}`;
    const targetOwner = reportingTarget?.owner ?? issue.org;
    const targetRepo = reportingTarget?.repo ?? issue.repo;

    const searchResults = await this.issueRepository.searchIssue({
      owner: targetOwner,
      repositoryName: targetRepo,
      type: 'issue',
      state: 'open',
      title: taskIssueTitle,
    });
    const exactMatch = searchResults.find((i) => i.title === taskIssueTitle);

    let taskIssueUrl: string;
    if (exactMatch) {
      taskIssueUrl = exactMatch.url;
    } else {
      const bodyLines = [
        `The preparation worker for ${issue.url} failed because the agent definition \`${missingAgentName}\` was not found.`,
        '',
        `- Missing agent name: \`${missingAgentName}\``,
        `- Failing item: ${issue.url}`,
        `- Error: ${sessionErrorLine ?? '(not captured)'}`,
      ];
      if (projectName !== null) {
        bodyLines.push(`- TDPM project: ${projectName}`);
      }
      const body = bodyLines.join('\n');
      if (!manager) {
        throw new Error(
          `'manager' is not configured: cannot create the missing-agent task issue for '${missingAgentName}' without an assignee. Set the 'manager' configuration key to a GitHub username.`,
        );
      }
      const issueNumber = await this.issueRepository.createNewIssue(
        targetOwner,
        targetRepo,
        taskIssueTitle,
        body,
        [manager],
        [],
      );
      taskIssueUrl = `https://github.com/${targetOwner}/${targetRepo}/issues/${issueNumber}`;
    }

    if (project.dependedIssueUrlSeparatedByComma) {
      await this.issueRepository.setDependedIssueUrl(
        issue.url,
        project,
        taskIssueUrl,
      );
    } else {
      console.warn(
        `dependedIssueUrlSeparatedByComma not configured; cannot block ${issue.url} via ${taskIssueUrl}`,
      );
    }

    issue.status = AWAITING_WORKSPACE_STATUS_NAME;
    await this.issueRepository.update(issue, project);
    await this.issueRepository.updateStatus(
      project,
      issue,
      awaitingWorkspaceStatusOption.id,
    );
    await this.patchConsoleTab(issue);
    await this.createCommentWithDedup(
      issue,
      `Session ended: agent definition \`${missingAgentName}\` was not found.\nItem blocked until the following task issue is resolved:\n${taskIssueUrl}`,
    );
  };

  private hasNonEmptyBodyInEditHistory = async (
    issueUrl: string,
  ): Promise<boolean> => {
    try {
      const bodies =
        await this.issueRepository.getIssueBodyEditHistory(issueUrl);
      return bodies.some((body) => body.trim().length > 0);
    } catch (error) {
      console.error(
        `notifyFinishedIssuePreparation: body edit history of ${issueUrl} could not be read, so STORY_SET_WITH_EMPTY_BODY is applied`,
        error,
      );
      return true;
    }
  };
  private collectRejections = async (
    issue: {
      url: string;
      labels: string[];
      isPr: boolean;
      body?: string | null;
      agent: string | null;
      story: string | null;
    },
    lastAgentReport: { content: string } | null,
    labelsNotRequiringPullRequest: string[],
    developerAgentNames?: string[] | null,
  ): Promise<{
    rejections: { type: RejectedReasonType; detail: string }[];
    approvedPrUrl: string | null;
  }> => {
    const rejections: { type: RejectedReasonType; detail: string }[] = [];

    if (!lastAgentReport && !isSilentDispatchAllowedByIssueBody(issue.body)) {
      rejections.push({
        type: 'NO_REPORT_FROM_AGENT_BOT',
        detail: 'NO_REPORT_FROM_AGENT_BOT',
      });
    }

    const trimmedBody =
      issue.body === null || issue.body === undefined ? '' : issue.body.trim();
    const hasActiveStory =
      issue.story !== null && !issue.story.startsWith(NO_STORY_STORY_NAME);
    if (
      !issue.isPr &&
      hasActiveStory &&
      trimmedBody.length === 0 &&
      (await this.hasNonEmptyBodyInEditHistory(issue.url))
    ) {
      rejections.push({
        type: 'STORY_SET_WITH_EMPTY_BODY',
        detail: 'STORY_SET_WITH_EMPTY_BODY',
      });
    }

    const { rejections: prRejections, approvedPrUrl } =
      await this.issueRejectionEvaluator.evaluate(
        issue,
        labelsNotRequiringPullRequest,
        { developerAgentNames, requestChangesOnMissingMustPath: true },
      );
    const effectiveDeveloperAgentNames = developerAgentNames ?? [];
    const lastReportIsFromDeveloperAgent =
      lastAgentReport !== null &&
      effectiveDeveloperAgentNames.some((name) =>
        isAgentReportBodyFromAgent(lastAgentReport.content, name, issue.agent),
      );
    const requiredPrRejections = !lastReportIsFromDeveloperAgent
      ? prRejections.filter(
          (rejection) => rejection.type !== 'PULL_REQUEST_NOT_FOUND',
        )
      : prRejections;
    return {
      rejections: [...rejections, ...requiredPrRejections],
      approvedPrUrl,
    };
  };

  private setDependedIssueUrlForAllOpenPRs = async (
    issue: { url: string; labels: string[] },
    issueUrl: string,
    project: Parameters<IssueRepository['get']>[1],
  ): Promise<void> => {
    if (!project.dependedIssueUrlSeparatedByComma) {
      console.warn(
        `dependedIssueUrlSeparatedByComma field not configured in project, skipping depended issue URL update for issue ${issueUrl}`,
      );
      return;
    }
    const openPRs = await this.issueRepository.findRelatedOpenPRs(issue.url);
    for (const pr of openPRs) {
      if (pr.url === issueUrl) {
        continue;
      }
      await this.issueRepository.setDependedIssueUrl(pr.url, project, issueUrl);
    }
  };

  private resolveLinkedPrWithCiFailure = async (
    issue: { url: string; agent: string | null },
    developerAgentNames: string[] | null,
  ): Promise<string | null> => {
    const effectiveDeveloperAgentNames = developerAgentNames ?? [];
    if (
      issue.agent === null ||
      effectiveDeveloperAgentNames.length === 0 ||
      effectiveDeveloperAgentNames.includes(issue.agent)
    ) {
      return null;
    }
    const openPrs = await this.issueRepository.findRelatedOpenPRs(issue.url);
    if (openPrs.length !== 1) {
      return null;
    }
    const pr = openPrs[0];
    return !pr.isPassedAllCiJob ? pr.url : null;
  };

  private sendWorkflowBlockerNotification = async (
    issueUrl: string,
    webhookUrlTemplate: string | null,
    project: Parameters<IssueRepository['getStoryObjectMap']>[0],
  ): Promise<void> => {
    if (webhookUrlTemplate === null) {
      return;
    }

    try {
      const storyObjectMap =
        await this.issueRepository.getStoryObjectMap(project);

      const isWorkflowBlocker = Array.from(storyObjectMap.values()).some(
        (storyObject) =>
          storyObject.story.name.toLowerCase().includes('workflow blocker') &&
          storyObject.issues.some((issue) => issue.url === issueUrl),
      );

      if (!isWorkflowBlocker) {
        return;
      }

      const message = `Workflow blocker resolved: ${issueUrl}`;
      const webhookUrl = webhookUrlTemplate
        .replace('{URL}', encodeURIComponent(issueUrl))
        .replace('{MESSAGE}', encodeURIComponent(message));

      await this.webhookRepository.sendGetRequest(webhookUrl);
    } catch (error) {
      console.warn('Failed to send workflow blocker notification:', error);
    }
  };

  private writeAwaitingOwnerStatus = async (
    project: Project,
    issue: Issue,
    awaitingWorkspaceStatusOption: { id: string },
    awaitingOwnerStatusOption: { id: string },
    statusAtRunStart: string | null,
    isTrustedAuthor: TrustedAuthorCheck,
    decisionReport: Comment | null,
    apiErrorTokenLine: string,
  ): Promise<boolean> => {
    const decision = await resolveAwaitingOwnerWrite({
      issue,
      project,
      repositories: {
        issueRepository: this.issueRepository,
        issueCommentRepository: this.issueCommentRepository,
      },
      statusAtRunStart,
      isTrustedAuthor,
      decisionReport,
    });
    if (decision === 'keepAwaitingWorkspaceAfterStatusChanged') {
      issue.status = AWAITING_WORKSPACE_STATUS_NAME;
      await this.patchConsoleTab(issue);
      return false;
    }
    if (decision === 'writeNothingBecauseStatusChanged') {
      return false;
    }
    if (decision === 'keepAwaitingWorkspace') {
      if (issue.status === AWAITING_WORKSPACE_STATUS_NAME) {
        await this.patchConsoleTab(issue);
        if (apiErrorTokenLine !== '') {
          await this.createCommentWithDedup(
            issue,
            `Auto Status Check: AWAITING_WORKSPACE${apiErrorTokenLine}`,
          );
        }
        return false;
      }
      issue.status = AWAITING_WORKSPACE_STATUS_NAME;
      await this.issueRepository.update(issue, project);
      await this.issueRepository.updateStatus(
        project,
        issue,
        awaitingWorkspaceStatusOption.id,
      );
      await this.patchConsoleTab(issue);
      if (apiErrorTokenLine !== '') {
        await this.createCommentWithDedup(
          issue,
          `Auto Status Check: AWAITING_WORKSPACE${apiErrorTokenLine}`,
        );
      }
      return false;
    }
    issue.status = AWAITING_OWNER_STATUS_NAME;
    await this.issueRepository.update(issue, project);
    await this.issueRepository.updateStatus(
      project,
      issue,
      awaitingOwnerStatusOption.id,
    );
    if (apiErrorTokenLine !== '') {
      await this.createCommentWithDedup(
        issue,
        `Auto Status Check: AWAITING_OWNER${apiErrorTokenLine}`,
      );
    }
    return true;
  };

  private patchConsoleTab = (issue: Issue): Promise<void> =>
    patchConsoleTab({
      consoleTabsRepository: this.consoleTabsRepository,
      issueRepository: this.issueRepository,
      issue,
    });

  private isReactivationTriggerPending = async (
    issue: Issue,
    project: Project,
  ): Promise<boolean> => {
    if (issue.dependedIssueUrls.length === 0) {
      try {
        const storyObjectMap =
          await this.issueRepository.getStoryObjectMap(project);
        for (const storyObject of storyObjectMap.values()) {
          const towerDefenceIssue = storyObject.issues.find(
            (i) => i.url === issue.url,
          );
          if (towerDefenceIssue) {
            issue.dependedIssueUrls = towerDefenceIssue.dependedIssueUrls;
            break;
          }
        }
      } catch (error) {
        console.warn(
          'Failed to enrich dependedIssueUrls from story object map:',
          error,
        );
      }
    }
    return (
      issue.dependedIssueUrls.length > 0 ||
      issueReactivationTriggerIsPending(issue, new Date())
    );
  };

  private hasPendingOwnerDecision = async (
    issue: Issue,
    dispatchStartedAt: Date | null,
    isTrustedAuthor: TrustedAuthorCheck,
  ): Promise<boolean> => {
    const comments =
      await this.issueCommentRepository.getCommentsFromIssue(issue);
    const lastAgentReportSinceDispatch =
      findLastAgentReportPostedSince(
        comments,
        isTrustedAuthor,
        dispatchStartedAt,
        issue.agent,
      ) ??
      findLastAgentReportPostedSince(
        comments,
        isTrustedAuthor,
        dispatchStartedAt,
        TRIAGER_AGENT_NAME,
      );
    return (
      (lastAgentReportSinceDispatch !== null &&
        extractNeedOwnerConfirmationOrApproval(
          lastAgentReportSinceDispatch.content,
        )) ||
      issueHasUnansweredOwnerConfirmationRequest(
        comments,
        isTrustedAuthor,
        issue.agent,
      )
    );
  };

  private formatReactivationTriggerMessage = (issue: {
    dependedIssueUrls: string[];
    nextActionDate: Date | null;
    nextActionHour: number | null;
  }): string => {
    const dependedIssueUrlValue =
      issue.dependedIssueUrls.length > 0
        ? issue.dependedIssueUrls.join(', ')
        : 'not set';
    const nextActionDateValue =
      issue.nextActionDate !== null
        ? issue.nextActionDate.toISOString().slice(0, 10)
        : 'not set';
    const nextActionHourValue =
      issue.nextActionHour !== null ? String(issue.nextActionHour) : 'not set';
    return `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n- Depended Issue URL: ${dependedIssueUrlValue}\n- Next Action Date: ${nextActionDateValue}\n- Next Action Hour: ${nextActionHourValue}`;
  };

  private failureCycleBoundaryOf = async (
    issue: Issue,
    isTrustedAuthor: (author: string) => boolean,
  ): Promise<Date | null> =>
    failureCycleBoundaryAt({
      comments: await this.issueCommentRepository.getCommentsFromIssue(issue),
      isTrustedAuthor,
      latestReopenedAt:
        await this.issueRepository.getLatestReopenedEventAt(issue),
    });

  private createCommentWithDedup = async (
    issue: Issue,
    body: string,
    dedupSince: Date | null = null,
  ): Promise<void> => {
    await commentCreateWithDedupRetry(
      body,
      async () => {
        const existing =
          await this.issueCommentRepository.getCommentsFromIssue(issue);
        return existing
          .filter(
            (c) =>
              dedupSince === null ||
              c.createdAt.getTime() > dedupSince.getTime(),
          )
          .map((c) => ({
            text: c.content,
            createdAt: c.createdAt,
          }));
      },
      async () => {
        await this.issueCommentRepository.createComment(issue, body);
      },
      () => new Date(),
      this.sleep,
    );
  };
}
