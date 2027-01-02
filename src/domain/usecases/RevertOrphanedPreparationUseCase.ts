import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { Comment } from '../entities/Comment';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  DONE_STATUS_NAME,
  FAILED_PREPARATION_STATUS_NAME,
  PREPARATION_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { resolveLabelsNotRequiringPullRequest } from './resolveLabelsNotRequiringPullRequest';
import { isAuthorAuthorizedForAutoStatusCheck } from './isAuthorAuthorizedForAutoStatusCheck';
import {
  CloseIssueAsRequest,
  extractCloseIssueAs,
} from './extractCloseIssueAs';
import { CloseIssueAsRequestApplier } from './CloseIssueAsRequestApplier';
import { extractWorkflowError } from './extractWorkflowError';
import { extractNeedOwnerConfirmationOrApproval } from './extractNeedOwnerConfirmationOrApproval';
import { issueHasUnansweredOwnerConfirmationRequest } from './issueHasUnansweredOwnerConfirmationRequest';
import { issueOwnerDecisionHoldIsReleased } from './issueOwnerDecisionHoldIsReleased';
import { findLastAgentReport, TRIAGER_AGENT_NAME } from './findLastAgentReport';
import { isAgentReportBody } from './isAgentReportBody';
import {
  DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP,
  resolveDispatchRepetition,
} from './resolveDispatchRepetition';
import {
  commentCreateWithDedupRetry,
  Sleep,
  realSleep,
} from '../services/commentCreateWithDedupRetry';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';
import { isOrphanedWorkerProcess } from './isOrphanedWorkerProcess';
import { createWorkerProcessSnapshot } from './workerProcessSnapshot';
import { isRefusedLaunchAttempt } from './isRefusedLaunchAttempt';
import { RevertFailedPreparationAfterRecoveryUseCase } from './RevertFailedPreparationAfterRecoveryUseCase';
import { isSignalTerminatedSession } from './isSignalTerminatedSession';
import { stripConsoleElapsedTimeLine } from './consoleElapsedTimeComment';
import { resolveAwaitingOwnerWrite } from './resolveAwaitingOwnerWrite';
import { ConsoleTabsRepository } from './adapter-interfaces/ConsoleTabsRepository';
import { patchConsoleTab } from './console/patchConsoleTab';
import {
  apiErrorTokenLineOf,
  failureCycleBoundaryAt,
  lastDispatchEndTokenFingerprintOf,
  nextDispatchFailureOf,
} from './countConsecutiveDispatchFailures';
import { SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE } from './autoStatusCheckComments';

const ORPHANED_PREPARATION_REJECTION_DETAIL = 'ORPHANED_PREPARATION';

type OrphanedPreparationOutcome =
  | 'advanceToQualityCheck'
  | 'advanceClosedIssueToQualityCheck'
  | 'advanceToWorkspace'
  | 'reject'
  | 'returnCiFailingPullRequestToWorkspace'
  | 'skip';

const isGitHubCommentFetchForbiddenError = (error: unknown): boolean =>
  error instanceof Error &&
  ((error.name === 'GitHubCommentFetchHttpError' &&
    'statusCode' in error &&
    error.statusCode === 403) ||
    error.name === 'GitHubRateLimitError');

export class RevertOrphanedPreparationUseCase {
  private readonly closeIssueAsRequestApplier: CloseIssueAsRequestApplier;

  constructor(
    readonly projectRepository: Pick<
      ProjectRepository,
      'findProjectIdByUrl' | 'getProject'
    >,
    readonly issueRepository: Pick<
      IssueRepository,
      | 'getAllIssues'
      | 'updateStatus'
      | 'findRelatedOpenPRs'
      | 'get'
      | 'searchIssue'
      | 'createNewIssue'
      | 'createCommentByUrl'
      | 'getIssueOrPullRequestComments'
      | 'addIssueToProject'
      | 'updateStoryByProjectItemId'
      | 'getLatestReopenedEventAt'
      | 'closeIssueByUrl'
    >,
    readonly issueCommentRepository: Pick<
      IssueCommentRepository,
      'getCommentsFromIssue' | 'createComment'
    >,
    readonly localCommandRunner: LocalCommandRunner,
    readonly sleep: Sleep = realSleep,
    readonly consoleTabsRepository?: ConsoleTabsRepository | null,
  ) {
    this.closeIssueAsRequestApplier = new CloseIssueAsRequestApplier(
      issueRepository,
    );
  }

  run = async (params: {
    projectUrl: string;
    preparationProcessCheckCommand: string;
    thresholdForAutoReject: number;
    thresholdForDispatchLoop?: number;
    awLogDirectoryPath?: string;
    awLogStaleThresholdMinutes?: number;
    awaitingOwnerStatus?: string | null;
    labelsAsLlmAgentName?: string[] | null;
    labelsNotRequiringPullRequest?: string[] | null;
    allowedIssueAuthors?: string[] | null;
    agents?: string[] | null;
    developerAgentNames?: string[] | null;
  }): Promise<void> => {
    const projectId = await this.projectRepository.findProjectIdByUrl(
      params.projectUrl,
    );
    if (!projectId) {
      throw new Error(`Project not found. projectUrl: ${params.projectUrl}`);
    }
    const project = await this.projectRepository.getProject(projectId);
    if (!project) {
      throw new Error(
        `Project not found. projectId: ${projectId} projectUrl: ${params.projectUrl}`,
      );
    }
    const { issues } = await this.issueRepository.getAllIssues(projectId);

    const preparationIssues = issues.filter(
      (issue) => issue.status === PREPARATION_STATUS_NAME && !issue.isPr,
    );

    const awaitingWorkspaceStatusOption = project.status.statuses.find(
      (s) => s.name === AWAITING_WORKSPACE_STATUS_NAME,
    );
    if (!awaitingWorkspaceStatusOption) {
      return;
    }

    const resolvedOwnerStatusName =
      params.awaitingOwnerStatus ?? AWAITING_OWNER_STATUS_NAME;
    const awaitingOwnerStatusOption = project.status.statuses.find(
      (s) => s.name === resolvedOwnerStatusName,
    );

    const failedPreparationStatusOption = project.status.statuses.find(
      (s) => s.name === FAILED_PREPARATION_STATUS_NAME,
    );

    const doneStatusOption = project.status.statuses.find(
      (s) => s.name === DONE_STATUS_NAME,
    );

    const advanceToQualityCheckStatusOptionId =
      awaitingOwnerStatusOption?.id ??
      doneStatusOption?.id ??
      awaitingWorkspaceStatusOption.id;

    const failures: Array<{ issueUrl: string; error: unknown }> = [];
    const workerProcessSnapshot = createWorkerProcessSnapshot(
      params.preparationProcessCheckCommand,
      this.localCommandRunner,
    );
    for (const issue of preparationIssues) {
      try {
        const isOrphaned = await isOrphanedWorkerProcess(
          issue,
          this.localCommandRunner,
          params,
          workerProcessSnapshot,
        );
        if (!isOrphaned) {
          continue;
        }
        if (issue.dependedIssueUrls.length > 0) {
          await this.issueRepository.updateStatus(
            project,
            issue,
            awaitingWorkspaceStatusOption.id,
          );
          await this.createCommentWithDedup(
            issue,
            `This issue has a dependency on: ${issue.dependedIssueUrls.join(', ')}. Reverting to Awaiting Workspace instead of escalating.`,
          );
          continue;
        }
        const { outcome, comments, ciFailingPrUrl, latestReopenedAt } =
          await this.evaluateOutcome(
            issue,
            resolveLabelsNotRequiringPullRequest(params),
            params.labelsNotRequiringPullRequest ?? [],
            params.labelsAsLlmAgentName ?? [],
            params.allowedIssueAuthors,
            params.developerAgentNames,
          );
        if (outcome === 'skip') {
          continue;
        }
        const isStillInPreparation = await this.isStillInStatus(
          issue,
          project,
          PREPARATION_STATUS_NAME,
          'orphaned preparation',
        );
        if (!isStillInPreparation) {
          continue;
        }
        const failedPreparationDedupSince = failureCycleBoundaryAt({
          comments,
          isTrustedAuthor: (author: string) =>
            isAuthorAuthorizedForAutoStatusCheck(
              author,
              params.allowedIssueAuthors,
            ),
          latestReopenedAt,
        });
        if (
          outcome === 'reject' &&
          (await isSignalTerminatedSession(
            issue,
            this.localCommandRunner,
            params.awLogDirectoryPath ?? null,
          ))
        ) {
          const interruptedFailure = nextDispatchFailureOf(
            {
              comments,
              isTrustedAuthor: (author: string) =>
                isAuthorAuthorizedForAutoStatusCheck(
                  author,
                  params.allowedIssueAuthors,
                ),
              latestReopenedAt,
            },
            'interrupted',
          );
          const launchEndedAt = new Date();
          if (
            failedPreparationStatusOption &&
            interruptedFailure.count >= params.thresholdForAutoReject
          ) {
            await this.issueRepository.updateStatus(
              project,
              issue,
              failedPreparationStatusOption.id,
            );
            await this.createCommentWithDedup(
              issue,
              `${SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE}\n\nSession ended before completing its turn for ${interruptedFailure.count} consecutive dispatches. Moved to Failed Preparation.`,
              launchEndedAt,
            );
            continue;
          }
          await this.issueRepository.updateStatus(
            project,
            issue,
            awaitingWorkspaceStatusOption.id,
          );
          await this.createCommentWithDedup(
            issue,
            SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
            launchEndedAt,
          );
          continue;
        }
        if (
          outcome === 'reject' &&
          (await isRefusedLaunchAttempt(
            issue,
            this.localCommandRunner,
            params.awLogDirectoryPath ?? null,
          ))
        ) {
          await this.issueRepository.updateStatus(
            project,
            issue,
            awaitingWorkspaceStatusOption.id,
          );
          continue;
        }
        const isTrustedAuthor = (author: string) =>
          isAuthorAuthorizedForAutoStatusCheck(
            author,
            params.allowedIssueAuthors,
          );
        const strictAgentReport = findLastAgentReport(
          comments,
          isTrustedAuthor,
          issue.agent,
        );
        const triagerAgentReport = findLastAgentReport(
          comments,
          isTrustedAuthor,
          TRIAGER_AGENT_NAME,
        );
        const lastAgentReport = strictAgentReport ?? triagerAgentReport;
        const closeIssueAsRequest: CloseIssueAsRequest = lastAgentReport
          ? extractCloseIssueAs(lastAgentReport.content)
          : { kind: 'notRequested' };
        if (
          lastAgentReport !== null &&
          closeIssueAsRequest.kind === 'requested' &&
          extractWorkflowError(lastAgentReport.content) === null &&
          !extractNeedOwnerConfirmationOrApproval(lastAgentReport.content)
        ) {
          const closeIssueAsRequestApplication =
            await this.closeIssueAsRequestApplier.apply({
              issue,
              project,
              projectUrl: params.projectUrl,
              stateReason: closeIssueAsRequest.stateReason,
            });
          if (
            closeIssueAsRequestApplication !==
            'notAppliedBecauseClosingPullRequestIsOpen'
          ) {
            continue;
          }
        }
        if (outcome === 'advanceClosedIssueToQualityCheck') {
          if (awaitingOwnerStatusOption) {
            await this.writeAwaitingOwnerStatus(
              project,
              issue,
              awaitingWorkspaceStatusOption,
              awaitingOwnerStatusOption,
              lastAgentReport,
              isTrustedAuthor,
            );
          } else {
            await this.issueRepository.updateStatus(
              project,
              issue,
              advanceToQualityCheckStatusOptionId,
            );
          }
          continue;
        }
        if (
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
          if (awaitingOwnerStatusOption) {
            await this.writeAwaitingOwnerStatus(
              project,
              issue,
              awaitingWorkspaceStatusOption,
              awaitingOwnerStatusOption,
              lastAgentReport,
              isTrustedAuthor,
            );
          }
          continue;
        }
        const repetition = resolveDispatchRepetition({
          agentFieldValue: issue.agent,
          currentDispatchHasNoReportRejection: false,
          comments,
          isTrustedAuthor,
          thresholdForAutoReject: params.thresholdForAutoReject,
          thresholdForDispatchLoop:
            params.thresholdForDispatchLoop ??
            DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP,
          dependedIssueUrls: issue.dependedIssueUrls,
          latestReopenedAt,
        });
        if (
          repetition.type === 'escalateSilentRedispatch' &&
          failedPreparationStatusOption
        ) {
          await this.issueRepository.updateStatus(
            project,
            issue,
            failedPreparationStatusOption.id,
          );
          await this.createCommentWithDedup(
            issue,
            repetition.comment,
            failedPreparationDedupSince,
          );
          continue;
        }
        if (repetition.type === 'escalateReportingLoop') {
          if (failedPreparationStatusOption) {
            await this.issueRepository.updateStatus(
              project,
              issue,
              failedPreparationStatusOption.id,
            );
          }
          await this.createCommentWithDedup(
            issue,
            repetition.comment,
            failedPreparationDedupSince,
          );
          continue;
        }
        if (repetition.type === 'escalateDispatchLoop') {
          if (failedPreparationStatusOption) {
            await this.issueRepository.updateStatus(
              project,
              issue,
              failedPreparationStatusOption.id,
            );
          }
          await this.createCommentWithDedup(
            issue,
            repetition.comment,
            failedPreparationDedupSince,
          );
          continue;
        }
        if (
          outcome === 'returnCiFailingPullRequestToWorkspace' &&
          ciFailingPrUrl
        ) {
          await this.issueRepository.updateStatus(
            project,
            issue,
            awaitingWorkspaceStatusOption.id,
          );
          await this.createCommentWithDedup(
            issue,
            `Auto Status Check: REJECTED\n- ANY_CI_JOB_FAILED_OR_IN_PROGRESS: ${ciFailingPrUrl}`,
          );
          continue;
        }
        if (outcome === 'advanceToQualityCheck') {
          if (awaitingOwnerStatusOption) {
            await this.writeAwaitingOwnerStatus(
              project,
              issue,
              awaitingWorkspaceStatusOption,
              awaitingOwnerStatusOption,
              lastAgentReport,
              isTrustedAuthor,
            );
          } else {
            await this.issueRepository.updateStatus(
              project,
              issue,
              advanceToQualityCheckStatusOptionId,
            );
          }
          continue;
        }
        if (outcome === 'advanceToWorkspace') {
          await this.issueRepository.updateStatus(
            project,
            issue,
            awaitingWorkspaceStatusOption.id,
          );
          continue;
        }

        const rejectionStatusMessage = `Auto Status Check: REJECTED\n- ${ORPHANED_PREPARATION_REJECTION_DETAIL}`;
        const rejectedFailure = nextDispatchFailureOf(
          {
            comments,
            isTrustedAuthor: (author: string) =>
              isAuthorAuthorizedForAutoStatusCheck(
                author,
                params.allowedIssueAuthors,
              ),
            latestReopenedAt,
          },
          'rejected',
        );
        const rejectionCarryLine = rejectedFailure.mergedIntoPrevious
          ? apiErrorTokenLineOf(lastDispatchEndTokenFingerprintOf(comments))
          : '';

        if (
          failedPreparationStatusOption &&
          rejectedFailure.count >= params.thresholdForAutoReject
        ) {
          await this.issueRepository.updateStatus(
            project,
            issue,
            failedPreparationStatusOption.id,
          );
          await this.createCommentWithDedup(
            issue,
            `${rejectionStatusMessage}\n\nFailed to pass the check automatically for ${params.thresholdForAutoReject} times${rejectionCarryLine}`,
            failedPreparationDedupSince,
          );
          continue;
        }

        await this.issueRepository.updateStatus(
          project,
          issue,
          awaitingWorkspaceStatusOption.id,
        );
        await this.issueCommentRepository.createComment(
          issue,
          `${rejectionStatusMessage}${rejectionCarryLine}`,
        );
      } catch (error) {
        if (error instanceof StaleProjectItemError) {
          console.warn(
            `RevertOrphanedPreparationUseCase: project item no longer exists in GitHub, skipping revert. issueUrl: ${issue.url} itemId: ${error.itemId}`,
          );
          continue;
        }
        failures.push({ issueUrl: issue.url, error });
      }
    }
    failures.push(
      ...(await new RevertFailedPreparationAfterRecoveryUseCase(
        this.issueRepository,
        this.issueCommentRepository,
      ).run({
        project,
        issues,
        workerProcessSnapshot,
        allowedIssueAuthors: params.allowedIssueAuthors ?? null,
        awaitingWorkspaceStatusOptionId: awaitingWorkspaceStatusOption.id,
      })),
    );
    if (failures.length > 0) {
      throw new AggregateError(
        failures.map((f) => f.error),
        `RevertOrphanedPreparationUseCase: failed to revert ${failures.length} issue(s): ${failures.map((f) => `${f.issueUrl} (${f.error instanceof Error ? f.error.message : String(f.error)})`).join(', ')}`,
      );
    }
  };

  private writeAwaitingOwnerStatus = async (
    project: Project,
    issue: Issue,
    awaitingWorkspaceStatusOption: { id: string },
    awaitingOwnerStatusOption: { id: string },
    decisionReport: Comment | null,
    isTrustedAuthor: (author: string) => boolean,
  ): Promise<void> => {
    const decision = await resolveAwaitingOwnerWrite({
      issue,
      project,
      repositories: {
        issueRepository: this.issueRepository,
        issueCommentRepository: this.issueCommentRepository,
      },
      statusAtRunStart: PREPARATION_STATUS_NAME,
      isTrustedAuthor,
      decisionReport,
    });
    if (decision === 'keepAwaitingWorkspaceAfterStatusChanged') {
      issue.status = AWAITING_WORKSPACE_STATUS_NAME;
      await patchConsoleTab({
        consoleTabsRepository: this.consoleTabsRepository,
        issueRepository: this.issueRepository,
        issue,
      });
      return;
    }
    if (decision === 'writeNothingBecauseStatusChanged') {
      return;
    }
    if (decision === 'keepAwaitingWorkspace') {
      await this.issueRepository.updateStatus(
        project,
        issue,
        awaitingWorkspaceStatusOption.id,
      );
      issue.status = AWAITING_WORKSPACE_STATUS_NAME;
      await patchConsoleTab({
        consoleTabsRepository: this.consoleTabsRepository,
        issueRepository: this.issueRepository,
        issue,
      });
      return;
    }
    await this.issueRepository.updateStatus(
      project,
      issue,
      awaitingOwnerStatusOption.id,
    );
  };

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

  private isStillInStatus = async (
    issue: Issue,
    project: Project,
    statusName: string,
    context: string,
  ): Promise<boolean> => {
    let liveIssue: Issue | null;
    try {
      liveIssue = await this.issueRepository.get(issue.url, project);
    } catch (error) {
      console.error(
        `Failed to re-read the live status before reverting ${context}. issueUrl: ${issue.url}`,
        error,
      );
      return false;
    }
    if (liveIssue === null) {
      console.error(
        `Issue not found while re-reading its live status before reverting ${context}. issueUrl: ${issue.url}`,
      );
      return false;
    }
    return liveIssue.status === statusName;
  };

  private evaluateOutcome = async (
    issue: Issue,
    labelsNotRequiringPullRequest: string[],
    explicitLabelsNotRequiringPullRequest: string[],
    explicitLabelsAsLlmAgentName: string[],
    allowedIssueAuthors: string[] | null | undefined,
    developerAgentNames?: string[] | null,
  ): Promise<{
    outcome: OrphanedPreparationOutcome;
    comments: Comment[];
    ciFailingPrUrl?: string;
    latestReopenedAt: Date | null;
  }> => {
    if (issue.isClosed) {
      try {
        return {
          outcome: 'advanceClosedIssueToQualityCheck',
          comments:
            await this.issueCommentRepository.getCommentsFromIssue(issue),
          latestReopenedAt: null,
        };
      } catch (error) {
        console.error(
          `Failed to fetch comments for closed orphaned preparation issue ${issue.url}, skipping without evaluating closeIssueAs:`,
          error,
        );
        return {
          outcome: 'skip',
          comments: [],
          latestReopenedAt: null,
        };
      }
    }
    let comments: Comment[];
    try {
      comments = await this.issueCommentRepository.getCommentsFromIssue(issue);
    } catch (error) {
      console.error(
        `Failed to fetch comments for orphaned preparation issue ${issue.url}, reverting to Awaiting Workspace:`,
        error,
      );
      if (isGitHubCommentFetchForbiddenError(error)) {
        return { outcome: 'skip', comments: [], latestReopenedAt: null };
      }
      return { outcome: 'reject', comments: [], latestReopenedAt: null };
    }
    const latestReopenedAt =
      await this.issueRepository.getLatestReopenedEventAt(issue);
    const lastComment = [...comments]
      .reverse()
      .find(
        (comment) =>
          stripConsoleElapsedTimeLine(comment.content).trim().length > 0,
      );
    if (!lastComment || !isAgentReportBody(lastComment.content)) {
      return { outcome: 'reject', comments, latestReopenedAt };
    }
    const categoryLabels = issue.labels.filter((label) =>
      label.startsWith('category:'),
    );
    const effectiveDeveloperAgentNames = developerAgentNames ?? [];
    const isNonDeveloperAgent =
      issue.agent != null &&
      !effectiveDeveloperAgentNames.includes(issue.agent);
    const hasLabelNotRequiringPullRequest = issue.labels.some((label) =>
      labelsNotRequiringPullRequest.includes(label),
    );
    const hasExplicitLabelNotRequiringPullRequest = issue.labels.some((label) =>
      explicitLabelsNotRequiringPullRequest.includes(label),
    );
    const hasLabelAsLlmAgentName = issue.labels.some((label) =>
      explicitLabelsAsLlmAgentName.includes(label),
    );
    const hasNonE2eCategoryLabel =
      categoryLabels.length > 0 && !categoryLabels.includes('category:e2e');
    if (
      isNonDeveloperAgent ||
      hasLabelNotRequiringPullRequest ||
      hasNonE2eCategoryLabel
    ) {
      const prsToCheck = await this.issueRepository.findRelatedOpenPRs(
        issue.url,
        { bypassCache: true },
      );
      if (prsToCheck.some((pr) => pr.isConflicted)) {
        return { outcome: 'reject', comments, latestReopenedAt };
      }
      if (isNonDeveloperAgent && effectiveDeveloperAgentNames.length > 0) {
        if (prsToCheck.length === 1 && !prsToCheck[0].isPassedAllCiJob) {
          return {
            outcome: 'returnCiFailingPullRequestToWorkspace',
            comments,
            ciFailingPrUrl: prsToCheck[0].url,
            latestReopenedAt,
          };
        }
      }
      if (
        isNonDeveloperAgent &&
        (!hasExplicitLabelNotRequiringPullRequest || hasLabelAsLlmAgentName) &&
        !hasNonE2eCategoryLabel
      ) {
        const isTrustedAuthor = (author: string) =>
          isAuthorAuthorizedForAutoStatusCheck(author, allowedIssueAuthors);
        const lastTrustedAgentReport = findLastAgentReport(
          comments,
          isTrustedAuthor,
          issue.agent,
        );
        const needsOwnerConfirmation =
          (lastTrustedAgentReport
            ? extractNeedOwnerConfirmationOrApproval(
                lastTrustedAgentReport.content,
              )
            : false) &&
          issueHasUnansweredOwnerConfirmationRequest(
            comments,
            isTrustedAuthor,
            issue.agent,
          );
        return {
          outcome: needsOwnerConfirmation
            ? 'advanceToQualityCheck'
            : 'advanceToWorkspace',
          comments,
          latestReopenedAt,
        };
      }
      return { outcome: 'advanceToQualityCheck', comments, latestReopenedAt };
    }

    const prsToCheck = await this.issueRepository.findRelatedOpenPRs(
      issue.url,
      { bypassCache: true },
    );

    if (prsToCheck.length !== 1) {
      return { outcome: 'reject', comments, latestReopenedAt };
    }

    const pr = prsToCheck[0];
    const hasRejections =
      pr.isConflicted ||
      !pr.isPassedAllCiJob ||
      !pr.isResolvedAllReviewComments;
    return {
      outcome: hasRejections ? 'reject' : 'advanceToQualityCheck',
      comments,
      latestReopenedAt,
    };
  };
}
