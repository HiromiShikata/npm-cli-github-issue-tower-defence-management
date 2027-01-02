import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import {
  FAILED_PREPARATION_STATUS_NAME,
  PREPARATION_STATUS_NAME,
} from '../entities/WorkflowStatus';
import { isAuthorAuthorizedForAutoStatusCheck } from './isAuthorAuthorizedForAutoStatusCheck';
import { isAgentReportBody } from './isAgentReportBody';
import {
  countFailedPreparationRecoveryReturns,
  FAILED_PREPARATION_RECOVERY_COMMENT_PREFIX,
  findFailedPreparationTransition,
  MAX_FAILED_PREPARATION_RECOVERY_RETURNS,
} from './failedPreparationRecovery';
import { WorkerProcessSnapshot } from './workerProcessSnapshot';

type RunningWorker = {
  issueUrl: string;
  startedAt: Date;
};

export class RevertFailedPreparationAfterRecoveryUseCase {
  constructor(
    private readonly issueRepository: Pick<
      IssueRepository,
      'get' | 'updateStatus'
    >,
    private readonly issueCommentRepository: Pick<
      IssueCommentRepository,
      'getCommentsFromIssue' | 'createComment'
    >,
  ) {}

  run = async (params: {
    project: Project;
    issues: Issue[];
    workerProcessSnapshot: WorkerProcessSnapshot;
    allowedIssueAuthors: string[] | null | undefined;
    awaitingWorkspaceStatusOptionId: string;
  }): Promise<Array<{ issueUrl: string; error: unknown }>> => {
    const candidates = params.issues.filter(
      (issue) =>
        issue.status === FAILED_PREPARATION_STATUS_NAME &&
        !issue.isPr &&
        !issue.isClosed &&
        issue.dependedIssueUrls.length === 0 &&
        issue.nextActionDate === null &&
        issue.nextActionHour === null,
    );
    if (candidates.length === 0) {
      return [];
    }
    const runningWorkers = await this.findRunningWorkers(
      params.issues,
      params.workerProcessSnapshot,
    );
    if (runningWorkers.length === 0) {
      return [];
    }

    const isTrustedAuthor = (author: string): boolean =>
      isAuthorAuthorizedForAutoStatusCheck(author, params.allowedIssueAuthors);
    const failures: Array<{ issueUrl: string; error: unknown }> = [];
    for (const issue of candidates) {
      try {
        await this.revertWhenRecovered(issue, {
          project: params.project,
          runningWorkers,
          isTrustedAuthor,
          awaitingWorkspaceStatusOptionId:
            params.awaitingWorkspaceStatusOptionId,
        });
      } catch (error) {
        failures.push({ issueUrl: issue.url, error });
      }
    }
    return failures;
  };

  private findRunningWorkers = async (
    issues: Issue[],
    workerProcessSnapshot: WorkerProcessSnapshot,
  ): Promise<RunningWorker[]> => {
    const workers: RunningWorker[] = [];
    for (const issue of issues) {
      if (
        issue.status !== PREPARATION_STATUS_NAME ||
        issue.isPr ||
        !issue.statusEnteredAt
      ) {
        continue;
      }
      let listing: Awaited<ReturnType<WorkerProcessSnapshot['findWorker']>>;
      try {
        listing = await workerProcessSnapshot.findWorker(issue.url);
      } catch (error) {
        console.error(
          `Failed to check the worker process for recovery evidence. issueUrl: ${issue.url}`,
          error,
        );
        continue;
      }
      if (listing === 'checkCommandMatched' || listing === 'awLauncherListed') {
        workers.push({ issueUrl: issue.url, startedAt: issue.statusEnteredAt });
      }
    }
    return workers;
  };

  private revertWhenRecovered = async (
    issue: Issue,
    context: {
      project: Project;
      runningWorkers: RunningWorker[];
      isTrustedAuthor: (author: string) => boolean;
      awaitingWorkspaceStatusOptionId: string;
    },
  ): Promise<void> => {
    const comments =
      await this.issueCommentRepository.getCommentsFromIssue(issue);
    const transition = findFailedPreparationTransition(
      comments,
      context.isTrustedAuthor,
      isAgentReportBody,
      issue.statusEnteredAt ?? null,
    );
    if (transition === null) {
      return;
    }
    const priorReturnCount = countFailedPreparationRecoveryReturns(
      comments,
      context.isTrustedAuthor,
      isAgentReportBody,
    );
    if (priorReturnCount >= MAX_FAILED_PREPARATION_RECOVERY_RETURNS) {
      return;
    }
    const workersStartedAfterTransition = context.runningWorkers.filter(
      (worker) =>
        worker.startedAt.getTime() > transition.transitionAt.getTime(),
    );
    if (workersStartedAfterTransition.length === 0) {
      return;
    }
    const liveIssue = await this.issueRepository.get(
      issue.url,
      context.project,
    );
    if (
      liveIssue === null ||
      liveIssue.status !== FAILED_PREPARATION_STATUS_NAME
    ) {
      return;
    }
    await this.issueRepository.updateStatus(
      context.project,
      issue,
      context.awaitingWorkspaceStatusOptionId,
    );
    await this.issueCommentRepository.createComment(
      issue,
      `${FAILED_PREPARATION_RECOVERY_COMMENT_PREFIX}\n\nReturned from Failed Preparation to Awaiting Workspace. The failure that moved it there (${transition.kind}) was not caused by this task's content, and a worker for another task has been running since that move, which shows the environment has recovered. Automatic returns since the last agent report or human comment: ${priorReturnCount + 1} of ${MAX_FAILED_PREPARATION_RECOVERY_RETURNS}.`,
    );
  };
}
