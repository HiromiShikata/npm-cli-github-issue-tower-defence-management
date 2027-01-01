import { Issue } from '../entities/Issue';
import type { ProjectRepositoryScope } from '../services/projectRepositoryScope';
import { IssueSummary } from '../entities/IssueSummary';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { Project } from '../entities/Project';
import {
  buildStoryObjectMap,
  findStoryIssueForOption,
  StoryObjectMap,
} from '../entities/StoryObjectMap';
import { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import { Member } from '../entities/Member';
import { DateRepository } from './adapter-interfaces/DateRepository';
import { SpreadsheetRepository } from './adapter-interfaces/SpreadsheetRepository';
import { ActionAnnouncementUseCase } from './ActionAnnouncementUseCase';
import { SetWorkflowManagementIssueToStoryUseCase } from './SetWorkflowManagementIssueToStoryUseCase';
import { ClearPastNextActionDateHourUseCase } from './ClearPastNextActionDateHourUseCase';
import { ClearDependedIssueURLUseCase } from './ClearDependedIssueURLUseCase';
import { SetDependedIssueUrlForOpenTaskPRsUseCase } from './SetDependedIssueUrlForOpenTaskPRsUseCase';
import { StaleTaskPullRequestCloseUseCase } from './StaleTaskPullRequestCloseUseCase';
import { CreateEstimationIssueUseCase } from './CreateEstimationIssueUseCase';
import { ChangeStatusByStoryColorUseCase } from './ChangeStatusByStoryColorUseCase';
import { DependedIssueURLRestoreUseCase } from './DependedIssueURLRestoreUseCase';
import { SetNoStoryIssueToStoryUseCase } from './SetNoStoryIssueToStoryUseCase';
import { CreateNewStoryByLabelUseCase } from './CreateNewStoryByLabelUseCase';
import { AssignNoAssigneeIssueToManagerUseCase } from './AssignNoAssigneeIssueToManagerUseCase';
import { UpdateIssueStatusByLabelUseCase } from './UpdateIssueStatusByLabelUseCase';
import { IssueNoStatusUpdateUseCase } from './IssueNoStatusUpdateUseCase';
import {
  RotationOrderEntry,
  StartPreparationUseCase,
} from './StartPreparationUseCase';
import { AgentDesignationLabelAdoptUseCase } from './AgentDesignationLabelAdoptUseCase';
import { RevertOrphanedPreparationUseCase } from './RevertOrphanedPreparationUseCase';
import { NonPreparationWorkerScopeStopUseCase } from './NonPreparationWorkerScopeStopUseCase';
import { RevertNotReadyReviewQueueIssueUseCase } from './RevertNotReadyReviewQueueIssueUseCase';
import { isRecord } from './isRecord';
import { resolveLabelsAsLlmAgentName } from './resolveLabelsAsLlmAgentName';
import { resolveAllowedIssueAuthors } from './resolveAllowedIssueAuthors';
import { ProjectRequiredFieldCreateUseCase } from './ProjectRequiredFieldCreateUseCase';
import {
  SetupTowerDefenceProjectUseCase,
  StaleProjectItemError,
} from './SetupTowerDefenceProjectUseCase';
import { UpdateRateLimitCacheUseCase } from './UpdateRateLimitCacheUseCase';
import {
  DailySecurityScanConfig,
  DailySecurityScanUseCase,
} from './DailySecurityScanUseCase';
import { QualityCheckAdvanceUseCase } from './QualityCheckAdvanceUseCase';
import { ReopenedDoneIssueRevertUseCase } from './ReopenedDoneIssueRevertUseCase';
import { ClosedStoryIssueReopenUseCase } from './ClosedStoryIssueReopenUseCase';
import { ConflictedIssueRevertUseCase } from './ConflictedIssueRevertUseCase';
import { OwnerRepliedIssueRevertUseCase } from './OwnerRepliedIssueRevertUseCase';
import { IssueAgentCommentWakeUseCase } from './IssueAgentCommentWakeUseCase';
import { ClosedAwaitingOwnerIssueRevertUseCase } from './ClosedAwaitingOwnerIssueRevertUseCase';
import {
  commentCreateWithDedupRetry,
  realSleep,
  Sleep,
} from '../services/commentCreateWithDedupRetry';
import {
  AWAITING_WORKSPACE_STATUS_NAME,
  PREPARATION_STATUS_NAME,
} from '../entities/WorkflowStatus';
import {
  createErrorAggregate,
  isTransientApiError,
} from './isTransientApiError';
import { WorkerHostCredentialRejectedError } from './workerHostCredentialRejection';
import { hasStatusLabelMismatch } from './statusLabelMismatch';
import { selectStatusTransitionCandidateUrls } from './selectStatusTransitionCandidateUrls';
import {
  issueStatusSnapshotOf,
  type IssueStatusSnapshot,
} from './issueStatusSnapshotOf';
import type { StatusTransitionSyncStateRepository } from './adapter-interfaces/StatusTransitionSyncStateRepository';

export class ProjectNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectNotFoundError';
  }
}

const SLOW_SWEEP_INTERVAL_SECONDS = 600;
const WORKFLOW_INCIDENT_ISSUE_TITLE =
  'Error in HandleScheduledEvent / workflow incident';

const TRANSIENT_NETWORK_ERROR_CODE_PATTERN =
  /\b(ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|ERR_NETWORK|ERR_SOCKET_CONNECTION_TIMEOUT)\b/;

const extractHttpStatusFromError = (error: Error): number | null => {
  if (!isRecord(error)) {
    return null;
  }
  const response: unknown = error.response;
  const values: unknown[] = [
    error.status,
    isRecord(response) ? response.status : null,
    error.code,
  ];
  for (const value of values) {
    if (typeof value === 'number' && Number.isInteger(value)) {
      return value;
    }
    if (typeof value === 'string' && /^\d{3}$/.test(value)) {
      return Number(value);
    }
  }
  return null;
};

const isTransientSpreadsheetApiError = (error: Error): boolean => {
  const status = extractHttpStatusFromError(error);
  if (status !== null) {
    return status === 429 || (status >= 500 && status <= 599);
  }
  if (
    error.name === 'TimeoutError' ||
    /request timed out/i.test(error.message)
  ) {
    return true;
  }
  const code: unknown = isRecord(error) ? error.code : null;
  if (
    typeof code === 'string' &&
    TRANSIENT_NETWORK_ERROR_CODE_PATTERN.test(code)
  ) {
    return true;
  }
  return (
    /\b(429|500|502|503|504)\b/.test(error.message) ||
    /rate.?limit/i.test(error.message) ||
    /internal error encountered/i.test(error.message) ||
    /socket hang up/i.test(error.message) ||
    TRANSIENT_NETWORK_ERROR_CODE_PATTERN.test(error.message)
  );
};

type OperationFailure = {
  description: string;
  error: unknown;
};

export type ChangedIssueStatusTransitionRecorder = {
  recordChangedIssueUrls: (input: {
    candidateIssueUrls: string[];
    issues: IssueStatusSnapshot[];
    projectId: Project['id'];
    graphqlRateLimitFloor: number;
  }) => Promise<unknown>;
};

const DEFAULT_STATUS_TRANSITION_GRAPHQL_RATE_LIMIT_FLOOR = 500;
const DEFAULT_DISPATCH_REPEAT_INTERVAL_SECONDS = 60;

type PreparationLaunchResult = Awaited<
  ReturnType<StartPreparationUseCase['run']>
>;

type PreparationDispatchCycle = {
  startWithFirstLaunch: (
    onlyIssueUrls: ReadonlySet<string>,
    blockedUrls: ReadonlySet<string>,
    pendingRestoreUrls: ReadonlySet<string> | null,
  ) => Promise<void>;
  markDependedIssueRestoreFinished: () => void;
  spawnedIssueUrls: () => Set<string>;
  prependFailure: (failure: Error) => void;
  stop: () => Promise<void>;
  finish: () => Promise<{
    rotationOrder: RotationOrderEntry[] | null;
    launchedWorkerCount?: number;
  }>;
};

export class HandleScheduledEventUseCase {
  constructor(
    readonly projectRequiredFieldCreateUseCase: ProjectRequiredFieldCreateUseCase,
    readonly setupTowerDefenceProjectUseCase: SetupTowerDefenceProjectUseCase,
    readonly actionAnnouncementUseCase: ActionAnnouncementUseCase,
    readonly setWorkflowManagementIssueToStoryUseCase: SetWorkflowManagementIssueToStoryUseCase,
    readonly clearPastNextActionUseCase: ClearPastNextActionDateHourUseCase,
    readonly clearDependedIssueURLUseCase: ClearDependedIssueURLUseCase,
    readonly setDependedIssueUrlForOpenTaskPRsUseCase: SetDependedIssueUrlForOpenTaskPRsUseCase,
    readonly staleTaskPullRequestCloseUseCase: StaleTaskPullRequestCloseUseCase,
    readonly createEstimationIssueUseCase: CreateEstimationIssueUseCase,
    readonly changeStatusByStoryColorUseCase: ChangeStatusByStoryColorUseCase,
    readonly dependedIssueURLRestoreUseCase: DependedIssueURLRestoreUseCase,
    readonly setNoStoryIssueToStoryUseCase: SetNoStoryIssueToStoryUseCase,
    readonly createNewStoryByLabelUseCase: CreateNewStoryByLabelUseCase,
    readonly assignNoAssigneeIssueToManagerUseCase: AssignNoAssigneeIssueToManagerUseCase,
    readonly updateIssueStatusByLabelUseCase: UpdateIssueStatusByLabelUseCase,
    readonly issueNoStatusUpdateUseCase: IssueNoStatusUpdateUseCase,
    readonly startPreparationUseCase: StartPreparationUseCase,
    readonly revertOrphanedPreparationUseCase: RevertOrphanedPreparationUseCase,
    readonly nonPreparationWorkerScopeStopUseCase: NonPreparationWorkerScopeStopUseCase,
    readonly conflictedIssueRevertUseCase: ConflictedIssueRevertUseCase,
    readonly ownerRepliedIssueRevertUseCase: OwnerRepliedIssueRevertUseCase,
    readonly closedAwaitingOwnerIssueRevertUseCase: ClosedAwaitingOwnerIssueRevertUseCase,
    readonly revertNotReadyReviewQueueIssueUseCase: RevertNotReadyReviewQueueIssueUseCase,
    readonly agentDesignationLabelAdoptUseCase: AgentDesignationLabelAdoptUseCase,
    readonly updateRateLimitCacheUseCase: UpdateRateLimitCacheUseCase | null,
    readonly dailySecurityScanUseCase: DailySecurityScanUseCase | null,
    readonly qualityCheckAdvanceUseCase: QualityCheckAdvanceUseCase,
    readonly reopenedDoneIssueRevertUseCase: ReopenedDoneIssueRevertUseCase,
    readonly closedStoryIssueReopenUseCase: ClosedStoryIssueReopenUseCase,
    readonly dateRepository: DateRepository,
    readonly spreadsheetRepository: SpreadsheetRepository,
    readonly projectRepository: ProjectRepository,
    readonly issueRepository: IssueRepository,
    readonly issueAgentCommentWakeUseCase: IssueAgentCommentWakeUseCase,
    private readonly sleep: Sleep = realSleep,
    readonly statusTransitionRecorder: ChangedIssueStatusTransitionRecorder | null = null,
    readonly statusTransitionSyncStateRepository: StatusTransitionSyncStateRepository | null = null,
  ) {}

  private async recordStatusTransitionsOfIssues(
    recorder: ChangedIssueStatusTransitionRecorder,
    syncStateRepository: StatusTransitionSyncStateRepository,
    input: {
      projectId: Project['id'];
      loadGraphqlRateLimitFloor: () => number;
      issues: Issue[];
    },
  ): Promise<void> {
    try {
      const issueStatuses = input.issues.map(issueStatusSnapshotOf);
      const storedState = await syncStateRepository.read();
      const candidateIssueUrls = selectStatusTransitionCandidateUrls({
        issues: issueStatuses,
        statusByIssueUrl: storedState.statusByIssueUrl,
      });
      if (
        candidateIssueUrls.length === 0 &&
        storedState.pendingIssueUrls.length === 0
      ) {
        return;
      }
      await recorder.recordChangedIssueUrls({
        candidateIssueUrls,
        issues: issueStatuses,
        projectId: input.projectId,
        graphqlRateLimitFloor: input.loadGraphqlRateLimitFloor(),
      });
    } catch (error) {
      console.error(
        `[HandleScheduledEvent] Failed to record status transitions: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  run = async (input: {
    projectName: string;
    org: string;
    projectUrl: string;
    manager: Member['name'];
    workingReport: {
      repo: string;
      members: Member['name'][];
      spreadsheetUrl: string;
    };
    urlOfStoryView: string;
    disabled: boolean;
    labelsAsLlmAgentName?: string[] | null;
    labelsNotRequiringPullRequest?: string[] | null;
    changeTargetPathAliases?: Record<string, string> | null;
    allowedIssueAuthors?: string[] | null;
    autoAssignManagerAuthors?: string[] | null;
    agents?: string[] | null;
    llmModelNameByAgentName?: Record<string, string> | null;
    agentDesignationLabelsToKeep?: string[] | null;
    startPreparation?: {
      defaultAgentName: string;
      defaultLlmModelName?: string | null;
      defaultLlmAgentName?: string | null;
      configFilePath: string;
      maximumPreparingIssuesCount: number | null;
      maxConcurrentWorkers?: number | null;
      utilizationPercentageThreshold?: number;
      allowedIssueAuthors?: string[] | null;
      preparationProcessCheckCommand?: string;
      codexHomeCandidates?: string[] | null;
      awLogDirectoryPath?: string;
      agentDefinitionsDirectoryPath?: string;
      awLogStaleThresholdMinutes?: number;
      awaitingOwnerStatus?: string | null;
      autoAdvanceQualityCheckEnabled?: boolean;
      autoRevertReopenedDoneEnabled?: boolean;
      labelsAsLlmAgentName?: string[] | null;
      dispatchRepeatIntervalSeconds?: number;
    } | null;
    thresholdForAutoReject?: number;
    thresholdForDispatchLoop?: number;
    queryToAddProjectEnabled?: boolean;
    loadStatusTransitionGraphqlRateLimitFloor?: () => number;
    queryToAddProject?: string | null;
    queryToAddProjectExcludedRepositories?: string[] | null;
    queryToAddProjectExcludedAuthors?: string[] | null;
    queryToAddManagerAssignedIssues?: string | null;
    addManagerAssignedIssuesFromAnyAuthor?: boolean;
    projectScope?: ProjectRepositoryScope | null;
    dailySecurityScan?: DailySecurityScanConfig | null;
    developerAgentNames?: string[] | null;
    allowedDependencyRepoNameWithOwner?: string | null;
    afterIssuesFetched?:
      ((project: Project, issues: Issue[]) => void | Promise<void>) | null;
  }): Promise<{
    project: Project;
    issues: Issue[];
    cacheUsed: boolean;
    targetDateTimes: Date[];
    storyIssues: StoryObjectMap;
    rotationOrder: RotationOrderEntry[] | null;
    launchedWorkerCount?: number;
    storyOptionWriteFailures: string[];
  } | null> => {
    if (input.disabled) {
      return null;
    }
    try {
      await this.projectRequiredFieldCreateUseCase.run({
        projectUrl: input.projectUrl,
        agents: input.agents ?? null,
        defaultAgentName: input.startPreparation?.defaultAgentName ?? null,
      });
    } catch (e) {
      if (!(e instanceof Error) || !isTransientApiError(e)) {
        throw e;
      }
      console.warn(
        `[HandleScheduledEvent] Transient API error in ProjectRequiredFieldCreateUseCase, skipping field setup for this cycle: ${e.name}: ${e.message}`,
      );
    }
    try {
      await this.setupTowerDefenceProjectUseCase.run({
        projectUrl: input.projectUrl,
      });
    } catch (e) {
      if (!(e instanceof Error) || !isTransientApiError(e)) {
        throw e;
      }
      console.warn(
        `[HandleScheduledEvent] Transient API error in SetupTowerDefenceProjectUseCase, skipping project setup for this cycle: ${e.name}: ${e.message}`,
      );
    }
    const projectId = await this.projectRepository.findProjectIdByUrl(
      input.projectUrl,
    );
    if (!projectId) {
      throw new ProjectNotFoundError(
        `Project not found. projectUrl: ${input.projectUrl}`,
      );
    }
    const now: Date = await this.dateRepository.now();
    const statusTransitionRecorder = this.statusTransitionRecorder;
    const statusTransitionSyncStateRepository =
      this.statusTransitionSyncStateRepository;
    const {
      issues: fetchedIssues,
      project,
      cacheUsed,
    }: {
      issues: Issue[];
      project: Project;
      cacheUsed: boolean;
    } = await this.issueRepository.getAllIssues(projectId);
    const pullRequestProjectItems = fetchedIssues.filter(
      (issue) => issue.isPr === true,
    );
    const pullRequestRemovalFailures: OperationFailure[] = [];
    for (const pullRequestProjectItem of pullRequestProjectItems) {
      await this.runOperationIsolatedWithErrors(
        `remove pull-request item ${pullRequestProjectItem.url} from project ${project.url}`,
        async () => {
          await this.issueRepository.removeIssueFromProject(
            project,
            pullRequestProjectItem.url,
          );
          await this.issueRepository.removeIssueFromProjectCache(
            project.id,
            pullRequestProjectItem,
          );
        },
        pullRequestRemovalFailures,
      );
    }
    if (pullRequestRemovalFailures.length > 0) {
      throw createErrorAggregate(
        pullRequestRemovalFailures.map(({ error }) => error),
        `Failed ${pullRequestRemovalFailures.length} operation(s) removing pull-request items from project ${project.url}: ${pullRequestRemovalFailures.map(({ description }) => description).join('; ')}`,
      );
    }
    const issues =
      pullRequestProjectItems.length > 0
        ? fetchedIssues.filter((issue) => issue.isPr !== true)
        : fetchedIssues;
    if (
      statusTransitionRecorder !== null &&
      statusTransitionSyncStateRepository !== null
    ) {
      await this.recordStatusTransitionsOfIssues(
        statusTransitionRecorder,
        statusTransitionSyncStateRepository,
        {
          projectId,
          loadGraphqlRateLimitFloor:
            input.loadStatusTransitionGraphqlRateLimitFloor ??
            (() => DEFAULT_STATUS_TRANSITION_GRAPHQL_RATE_LIMIT_FLOOR),
          issues,
        },
      );
    }
    const storyIssues: StoryObjectMap = await this.storyIssues({
      project,
      issues,
    });
    try {
      await this.closedStoryIssueReopenUseCase.run({
        issues,
        storyObjectMap: storyIssues,
        storyIssueOwnerRepo: `${input.org}/${input.workingReport.repo}`,
      });
    } catch (reopenError) {
      console.error(
        `[HandleScheduledEvent] Failed to reopen closed story issues for project ${project.url}: ${reopenError instanceof Error ? reopenError.message : String(reopenError)}`,
        reopenError,
      );
    }
    if (input.afterIssuesFetched) {
      await input.afterIssuesFetched(project, issues);
    }
    const storyOptionWriteFailures: string[] = [];
    let openStoryIssueSummaries: IssueSummary[] | null = null;
    const projectStory = project.story;
    const allOptionNames = (projectStory?.stories ?? []).map(
      (story) => story.name,
    );
    for (const storyObject of storyIssues.values()) {
      if (!projectStory) {
        break;
      }
      const judgedStoryIssue = storyObject.storyIssue;
      if (
        judgedStoryIssue !== null &&
        judgedStoryIssue.itemId &&
        judgedStoryIssue.storyOptionId !== storyObject.story.id
      ) {
        await this.refetchAndWriteStoryOption({
          projectId,
          storyName: storyObject.story.name,
          issueUrl: judgedStoryIssue.url,
          projectItemId: judgedStoryIssue.itemId,
          failures: storyOptionWriteFailures,
        });
      }
      if (
        (storyObject.storyIssue !== null && !storyObject.storyIssue.isClosed) ||
        storyObject.story.name.startsWith('regular / ') ||
        storyObject.story.color === 'GRAY'
      ) {
        continue;
      }
      if (openStoryIssueSummaries === null) {
        openStoryIssueSummaries =
          await this.issueRepository.getIssueSummariesByLabelAndState({
            owner: input.org,
            repositoryName: input.workingReport.repo,
            label: 'story',
            state: 'open',
          });
      }
      const matchedOpenStoryIssue = findStoryIssueForOption({
        optionName: storyObject.story.name,
        allOptionNames,
        candidateIssues: openStoryIssueSummaries,
      });
      if (matchedOpenStoryIssue) {
        const closedBoardStoryIssue = findStoryIssueForOption({
          optionName: storyObject.story.name,
          allOptionNames,
          candidateIssues: issues.filter(
            (issue) => issue.isClosed && issue.labels.includes('story'),
          ),
        });
        const matchedIssueState: Issue | null =
          closedBoardStoryIssue === undefined
            ? await this.issueRepository.getIssueByUrl(
                matchedOpenStoryIssue.url,
              )
            : {
                ...closedBoardStoryIssue,
                title: matchedOpenStoryIssue.title,
                url: matchedOpenStoryIssue.url,
                storyOptionId: null,
                itemId: '',
                isClosed: false,
                state: 'OPEN',
                stateReason: 'REOPENED',
              };
        if (matchedIssueState) {
          let projectItemId = matchedIssueState.itemId;
          if (!projectItemId) {
            await this.runOperationIsolated(
              `add judged story issue to the project board: issue=${matchedIssueState.url} story="${storyObject.story.name}"`,
              async () => {
                projectItemId = await this.issueRepository.addIssueToProject(
                  project,
                  matchedIssueState.url,
                );
              },
              storyOptionWriteFailures,
            );
          }
          if (
            projectItemId &&
            matchedIssueState.storyOptionId !== storyObject.story.id
          ) {
            await this.refetchAndWriteStoryOption({
              projectId,
              storyName: storyObject.story.name,
              issueUrl: matchedIssueState.url,
              projectItemId,
              failures: storyOptionWriteFailures,
            });
          }
          const isAlreadyInIssues = issues.some(
            (issue) => issue.url === matchedIssueState.url,
          );
          if (!isAlreadyInIssues) {
            issues.push(matchedIssueState);
          }
          storyObject.storyIssue = matchedIssueState;
          storyObject.issues.push(matchedIssueState);
        }
        continue;
      }
      const hasClosedStoryIssue =
        findStoryIssueForOption({
          optionName: storyObject.story.name,
          allOptionNames,
          candidateIssues: issues.filter(
            (issue) => issue.isClosed && issue.labels.includes('story'),
          ),
        }) !== undefined;
      if (hasClosedStoryIssue) {
        continue;
      }
      const storyStartTime = Date.now();
      console.log(
        `[HandleScheduledEvent] Creating story issue: story="${storyObject.story.name}"`,
      );
      const issueNumber = await this.issueRepository.createNewIssue(
        input.org,
        input.workingReport.repo,
        storyObject.story.name,
        storyObject.story.description,
        [input.manager],
        ['story'],
        projectId,
        storyObject.story.name,
      );
      const issueUrl = `https://github.com/${input.org}/${input.workingReport.repo}/issues/${issueNumber}`;
      const projectItemId = await this.issueRepository.addIssueToProject(
        project,
        issueUrl,
      );
      await this.refetchAndWriteStoryOption({
        projectId,
        storyName: storyObject.story.name,
        issueUrl,
        projectItemId,
        failures: storyOptionWriteFailures,
      });
      console.log(
        `[HandleScheduledEvent] Waiting for story update: url=${issueUrl}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 10 * 1000));
      const newIssue = await this.issueRepository.getIssueByUrl(issueUrl);
      if (!newIssue) {
        throw new Error(`Issue not found. URL: ${issueUrl}`);
      }
      storyObject.storyIssue = newIssue;
      issues.push(newIssue);
      storyObject.issues.push(newIssue);
      await this.issueRepository.appendIssueToProjectCache(projectId, newIssue);
      console.log(
        `[HandleScheduledEvent] Story issue created: story="${storyObject.story.name}" elapsed=${Date.now() - storyStartTime}ms`,
      );
    }

    let targetDateTimes: Date[] = [];
    try {
      targetDateTimes = await this.findTargetDateAndUpdateLastExecutionDateTime(
        input.workingReport.spreadsheetUrl,
        now,
        input.org,
        input.workingReport.repo,
        input.manager,
      );
    } catch (e) {
      if (!(e instanceof Error) || !isTransientSpreadsheetApiError(e)) {
        throw e;
      }
      console.warn(
        `[HandleScheduledEvent] Transient spreadsheet API error while updating last execution date time, skipping this spreadsheet operation and continuing the cycle: ${e.name}: ${e.message}`,
      );
    }

    let runSlowSweep = false;
    try {
      runSlowSweep = await this.shouldRunSlowSweep(
        input.workingReport.spreadsheetUrl,
        now,
        input.org,
        input.workingReport.repo,
        input.manager,
      );
    } catch (e) {
      if (!(e instanceof Error) || !isTransientSpreadsheetApiError(e)) {
        throw e;
      }
      console.warn(
        `[HandleScheduledEvent] Transient spreadsheet API error while checking slow sweep schedule, skipping slow sweep for this cycle: ${e.name}: ${e.message}`,
      );
    }

    let rotationOrder: RotationOrderEntry[] | null;
    let launchedWorkerCount: number | null = null;
    try {
      const useCaseResult = await this.runEachUseCases(
        input,
        project,
        issues,
        cacheUsed,
        targetDateTimes,
        storyIssues,
        runSlowSweep,
        now,
      );
      rotationOrder = useCaseResult.rotationOrder;
      launchedWorkerCount =
        useCaseResult.launchedWorkerCount ?? launchedWorkerCount;
    } catch (e) {
      if (!(e instanceof Error)) {
        throw e;
      }
      if (!isTransientApiError(e)) {
        if (e instanceof WorkerHostCredentialRejectedError) {
          throw e;
        }
        await this.reportWorkflowIncident(input, e);
      }
      throw e;
    }

    return {
      project,
      issues,
      cacheUsed,
      targetDateTimes,
      storyIssues,
      rotationOrder,
      ...(launchedWorkerCount === null ? {} : { launchedWorkerCount }),
      storyOptionWriteFailures,
    };
  };

  private createCommentByUrlWithDedup = async (
    url: string,
    commentBody: string,
  ): Promise<void> => {
    await commentCreateWithDedupRetry(
      commentBody,
      async () => {
        const existing =
          await this.issueRepository.getIssueOrPullRequestComments(url);
        return existing.map((c) => ({
          text: c.body,
          createdAt: c.createdAt,
        }));
      },
      async () => {
        await this.issueRepository.createCommentByUrl(url, commentBody);
      },
      () => new Date(),
      this.sleep,
    );
  };

  private reportWorkflowIncident = async (
    input: Parameters<HandleScheduledEventUseCase['run']>[0],
    error: Error,
  ): Promise<void> => {
    const errorBody = `${error.message}
\`\`\`
${error.stack}
\`\`\`
\`\`\`
${JSON.stringify(error)}
\`\`\`

`;
    const existingIncidentIssues = await this.issueRepository.searchIssue({
      owner: input.org,
      repositoryName: input.workingReport.repo,
      type: 'issue',
      state: 'open',
      title: WORKFLOW_INCIDENT_ISSUE_TITLE,
    });
    if (existingIncidentIssues.length > 0) {
      await this.createCommentByUrlWithDedup(
        existingIncidentIssues[0].url,
        errorBody,
      );
    } else {
      await this.issueRepository.createNewIssue(
        input.org,
        input.workingReport.repo,
        WORKFLOW_INCIDENT_ISSUE_TITLE,
        errorBody,
        [input.manager],
        ['error'],
      );
    }
  };

  private refetchAndWriteStoryOption = async (input: {
    projectId: Project['id'];
    storyName: string;
    issueUrl: string;
    projectItemId: string;
    failures: string[];
  }): Promise<void> => {
    const { projectId, storyName, issueUrl, projectItemId, failures } = input;
    await this.runOperationIsolated(
      `write Story field for issue ${issueUrl} (story="${storyName}")`,
      async () => {
        const freshProject = await this.projectRepository.getProject(projectId);
        const freshStory = freshProject?.story ?? null;
        if (!freshProject || !freshStory) {
          console.warn(
            `[HandleScheduledEvent] Skipping Story field write because the project or its Story field could not be re-fetched: issue=${issueUrl} story="${storyName}"`,
          );
          return;
        }
        const matchingStoryOption = freshStory.stories.find(
          (option) => option.name === storyName,
        );
        if (!matchingStoryOption) {
          console.warn(
            `[HandleScheduledEvent] Skipping Story field write because no Story option currently matches the story name: issue=${issueUrl} story="${storyName}"`,
          );
          return;
        }
        try {
          await this.issueRepository.updateStoryByProjectItemId(
            { ...freshProject, story: freshStory },
            projectItemId,
            matchingStoryOption.id,
          );
        } catch (error) {
          if (error instanceof StaleProjectItemError) {
            console.warn(
              `[HandleScheduledEvent] Skipping stale project item while writing Story field for issue ${issueUrl}: itemId=${error.itemId}`,
            );
            return;
          }
          throw error;
        }
      },
      failures,
    );
  };
  private createPreparationDispatchCycle = (
    input: Parameters<HandleScheduledEventUseCase['run']>[0],
    project: Project,
    startPreparation: NonNullable<
      Parameters<HandleScheduledEventUseCase['run']>[0]['startPreparation']
    >,
  ): PreparationDispatchCycle => {
    const intervalMs =
      (startPreparation.dispatchRepeatIntervalSeconds ??
        DEFAULT_DISPATCH_REPEAT_INTERVAL_SECONDS) * 1000;
    const allowedIssueAuthors = resolveAllowedIssueAuthors({
      topLevel: input.allowedIssueAuthors,
      startPreparation: startPreparation.allowedIssueAuthors,
    });
    const labelsAsLlmAgentName = resolveLabelsAsLlmAgentName({
      topLevel: input.labelsAsLlmAgentName,
      startPreparation: startPreparation.labelsAsLlmAgentName,
    });
    const spawned: {
      issueUrls: Set<string>;
      countByToken: Record<string, number>;
    } = {
      issueUrls: new Set<string>(),
      countByToken: {},
    };
    const failures: Error[] = [];
    let blockedIssueUrls: ReadonlySet<string> = new Set<string>();
    let pendingRestoreUrls: ReadonlySet<string> | null = null;
    let launchedWorkerCount: number | undefined;
    let stopRepeats: () => void = () => undefined;
    const stopSignal = new Promise<void>((resolve) => {
      stopRepeats = resolve;
    });
    let repeatLoop: Promise<PreparationLaunchResult | null> =
      Promise.resolve(null);

    const launch = async (
      launchKind: 'first' | 'repeat' | 'final',
      onlyIssueUrls: ReadonlySet<string> | undefined,
    ): Promise<PreparationLaunchResult | null> => {
      const spawnRecord: {
        issueUrls: string[];
        countByToken: Record<string, number>;
      } = {
        issueUrls: [],
        countByToken: {},
      };
      const launchBlockedIssueUrls =
        pendingRestoreUrls === null
          ? blockedIssueUrls
          : new Set([...blockedIssueUrls, ...pendingRestoreUrls]);
      try {
        const result = await this.startPreparationUseCase.run({
          projectUrl: input.projectUrl,
          defaultAgentName: startPreparation.defaultAgentName,
          defaultLlmModelName: startPreparation.defaultLlmModelName ?? null,
          defaultLlmAgentName: startPreparation.defaultLlmAgentName ?? null,
          configFilePath: startPreparation.configFilePath,
          maximumPreparingIssuesCount:
            startPreparation.maximumPreparingIssuesCount,
          maxConcurrentWorkers: startPreparation.maxConcurrentWorkers ?? null,
          allowedIssueAuthors,
          manager: input.manager,
          codexHomeCandidates: startPreparation.codexHomeCandidates ?? null,
          labelsAsLlmAgentName,
          agents: input.agents ?? null,
          llmModelNameByAgentName: input.llmModelNameByAgentName,
          ...(onlyIssueUrls === undefined ? {} : { onlyIssueUrls }),
          ...(spawned.issueUrls.size > 0
            ? {
                preSpawned: {
                  issueUrls: new Set(spawned.issueUrls),
                  countByToken: { ...spawned.countByToken },
                },
              }
            : {}),
          spawnRecord,
          ...(launchBlockedIssueUrls.size > 0
            ? { blockedIssueUrls: launchBlockedIssueUrls }
            : {}),
        });
        if (result.launchedWorkerCount !== undefined) {
          launchedWorkerCount =
            (launchedWorkerCount ?? 0) + result.launchedWorkerCount;
        }
        return result;
      } catch (error) {
        const failure =
          error instanceof Error
            ? error
            : new Error(String(error), { cause: error });
        if (launchKind === 'first') {
          console.error(
            `Early preparation dispatch failed for project ${project.url}; housekeeping and late dispatch still run, and the failure is rethrown after them: ${failure.message}`,
            failure,
          );
        } else if (launchKind === 'final') {
          const credentialRejectedBefore = failures.some(
            (earlier) => earlier instanceof WorkerHostCredentialRejectedError,
          );
          if (credentialRejectedBefore) {
            console.error(
              `The late dispatch also failed after the early credential rejection for project ${project.url}; the credential rejection is rethrown so its alert is written: ${String(error)}`,
              error,
            );
          } else {
            console.error(
              `The late dispatch failed for project ${project.url}; the failure is rethrown after housekeeping: ${failure.message}`,
              failure,
            );
          }
        } else {
          console.error(
            `[HandleScheduledEvent] Preparation dispatch launch failed for project ${project.url}; the next launch of this cycle still runs, and the failure is rethrown at the end of the cycle: ${failure.message}`,
            failure,
          );
        }
        failures.push(failure);
        return null;
      } finally {
        for (const issueUrl of spawnRecord.issueUrls) {
          spawned.issueUrls.add(issueUrl);
        }
        for (const [token, count] of Object.entries(spawnRecord.countByToken)) {
          spawned.countByToken[token] =
            (spawned.countByToken[token] ?? 0) + count;
        }
      }
    };

    const runRepeats = async (
      firstLaunchStartedAtMs: number,
    ): Promise<PreparationLaunchResult | null> => {
      let lastLaunchStartedAtMs = firstLaunchStartedAtMs;
      for (;;) {
        const waitMs = Math.max(
          0,
          lastLaunchStartedAtMs +
            intervalMs -
            (await this.dateRepository.now()).getTime(),
        );
        const stopped = await Promise.race([
          Promise.resolve(this.sleep(waitMs)).then(() => false),
          stopSignal.then(() => true),
        ]);
        if (stopped) {
          return launch('final', undefined);
        }
        lastLaunchStartedAtMs = (await this.dateRepository.now()).getTime();
        await launch('repeat', undefined);
      }
    };

    const startWithFirstLaunch = async (
      onlyIssueUrls: ReadonlySet<string>,
      blockedUrls: ReadonlySet<string>,
      pendingUrls: ReadonlySet<string> | null,
    ): Promise<void> => {
      blockedIssueUrls = blockedUrls;
      pendingRestoreUrls = pendingUrls;
      const firstLaunchStartedAtMs = (
        await this.dateRepository.now()
      ).getTime();
      const firstLaunch = launch('first', onlyIssueUrls);
      repeatLoop = firstLaunch
        .then(() => runRepeats(firstLaunchStartedAtMs))
        .catch((error: unknown) => {
          const failure =
            error instanceof Error
              ? error
              : new Error(String(error), { cause: error });
          console.error(
            `[HandleScheduledEvent] Preparation dispatch repeat loop failed for project ${project.url}; the failure is rethrown at the end of the cycle: ${failure.message}`,
            failure,
          );
          failures.push(failure);
          return null;
        });
    };

    const stop = async (): Promise<void> => {
      stopRepeats();
      await repeatLoop;
    };

    const finish = async (): Promise<{
      rotationOrder: RotationOrderEntry[] | null;
      launchedWorkerCount?: number;
    }> => {
      await stop();
      const finalLaunch = await repeatLoop;
      const credentialFailure = failures.find(
        (failure): failure is WorkerHostCredentialRejectedError =>
          failure instanceof WorkerHostCredentialRejectedError,
      );
      if (credentialFailure !== undefined) {
        for (const failure of failures) {
          if (failure === credentialFailure || isTransientApiError(failure)) {
            continue;
          }
          await this.reportWorkflowIncident(input, failure);
        }
        throw credentialFailure;
      }
      if (failures.length === 1) {
        throw failures[0];
      }
      if (failures.length > 1) {
        throw createErrorAggregate(
          failures,
          `Preparation dispatch failures occurred for project ${project.url}: ${failures.map((failure) => failure.message).join('; ')}`,
        );
      }
      return {
        rotationOrder: finalLaunch?.rotationOrder ?? null,
        ...(launchedWorkerCount === undefined ? {} : { launchedWorkerCount }),
      };
    };

    return {
      startWithFirstLaunch,
      markDependedIssueRestoreFinished: () => {
        pendingRestoreUrls = null;
      },
      spawnedIssueUrls: () => new Set(spawned.issueUrls),
      prependFailure: (failure: Error) => {
        failures.unshift(failure);
      },
      stop,
      finish,
    };
  };

  runEachUseCases = async (
    input: Parameters<HandleScheduledEventUseCase['run']>[0],
    project: Project,
    issues: Issue[],
    cacheUsed: boolean,
    targetDateTimes: Date[],
    storyObjectMap: StoryObjectMap,
    runSlowSweep: boolean,
    now: Date,
  ): Promise<{
    rotationOrder: RotationOrderEntry[] | null;
    launchedWorkerCount?: number;
  }> => {
    const failures: string[] = [];
    const startPreparation = input.startPreparation;
    const dispatchCycle = startPreparation
      ? this.createPreparationDispatchCycle(input, project, startPreparation)
      : null;
    const blockedIssueUrls = new Set<string>();
    let slowSweepFailure: Error | null = null;
    const statusLabelUpdatedIssueUrls = new Set<string>();
    const issueStatusBeforeLabelUpdate = new Map(
      issues.map((issue) => [issue.url, issue.status]),
    );
    const labelsAsLlmAgentName = resolveLabelsAsLlmAgentName({
      topLevel: input.labelsAsLlmAgentName,
      startPreparation: input.startPreparation?.labelsAsLlmAgentName,
    });
    const allowedIssueAuthors = resolveAllowedIssueAuthors({
      topLevel: input.allowedIssueAuthors,
      startPreparation: input.startPreparation?.allowedIssueAuthors,
    });
    try {
      await this.runOperationIsolated(
        `update issue status by label for project ${project.url}`,
        () =>
          this.updateIssueStatusByLabelUseCase.run({
            project,
            issues,
            earlyLaunchedIssueUrls: new Set<string>(),
          }),
        failures,
      );
      for (const issue of issues) {
        if (issueStatusBeforeLabelUpdate.get(issue.url) !== issue.status) {
          statusLabelUpdatedIssueUrls.add(issue.url);
        }
      }
      if (startPreparation && dispatchCycle !== null) {
        const earlyDispatchIssueUrls = new Set(
          issues
            .filter(
              (issue) =>
                issue.status === AWAITING_WORKSPACE_STATUS_NAME &&
                (issue.agent !== null ||
                  issue.labels.some((label) =>
                    (input.agents ?? []).includes(label),
                  ) ||
                  (typeof startPreparation.defaultAgentName === 'string' &&
                    startPreparation.defaultAgentName.length > 0)) &&
                !hasStatusLabelMismatch(issue),
            )
            .map((issue) => issue.url),
        );
        await dispatchCycle.startWithFirstLaunch(
          earlyDispatchIssueUrls,
          blockedIssueUrls,
          runSlowSweep
            ? new Set(
                issues
                  .filter((issue) => issue.dependedIssueUrls.length > 0)
                  .map((issue) => issue.url),
              )
            : null,
        );
      }
      await this.runOperationIsolated(
        `set depended issue URL for open task PRs for project ${project.url}`,
        () =>
          this.setDependedIssueUrlForOpenTaskPRsUseCase.run({
            project,
            issues,
          }),
        failures,
      );
      if (runSlowSweep) {
        try {
          await this.runSlowSweepUseCases(
            input,
            project,
            issues,
            cacheUsed,
            targetDateTimes,
            storyObjectMap,
            now,
            blockedIssueUrls,
            statusLabelUpdatedIssueUrls,
            () => dispatchCycle?.markDependedIssueRestoreFinished(),
          );
        } catch (error) {
          if (!(error instanceof Error)) {
            throw error;
          }
          console.error(
            `[HandleScheduledEvent] Slow sweep failed for project ${project.url}; dispatch still runs in this cycle and the failure is rethrown after it: ${error.message}`,
            error,
          );
          slowSweepFailure = error;
        }
      } else {
        await this.runOperationIsolated(
          `remove resolved depended issue URLs for project ${project.url}`,
          () =>
            this.clearDependedIssueURLUseCase.removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue(
              { project, issues },
            ),
          failures,
        );
        await this.runOperationIsolated(
          `change status by story color for project ${project.url}`,
          () =>
            this.changeStatusByStoryColorUseCase.run({
              project,
              org: input.org,
              repo: input.workingReport.repo,
              storyObjectMap,
              manager: input.manager,
              statusLabelUpdatedIssueUrls,
            }),
          failures,
        );
      }
      await this.createNewStoryByLabelUseCase.run({
        project,
        cacheUsed,
        org: input.org,
        repo: input.workingReport.repo,
        storyObjectMap,
        issues,
      });
      await this.agentDesignationLabelAdoptUseCase.run({
        project,
        issues,
        agents: input.agents ?? null,
        agentDesignationLabelsToKeep:
          input.agentDesignationLabelsToKeep ?? null,
        defaultAgentName: input.startPreparation?.defaultAgentName ?? null,
        earlyLaunchedIssueUrls:
          dispatchCycle?.spawnedIssueUrls() ?? new Set<string>(),
      });
      await this.runOperationIsolated(
        `set workflow-management issues to Story for project ${project.url}`,
        () =>
          this.setWorkflowManagementIssueToStoryUseCase.run({
            targetDates: targetDateTimes,
            project,
            issues,
            cacheUsed,
          }),
        failures,
      );
      await this.runOperationIsolated(
        `set NO STORY issues to Story for project ${project.url}`,
        () =>
          this.setNoStoryIssueToStoryUseCase.run({
            targetDates: targetDateTimes,
            project,
            issues,
            cacheUsed,
          }),
        failures,
      );
      await this.runOperationIsolated(
        `revert owner-replied Awaiting Owner issues for project ${project.url}`,
        () =>
          this.ownerRepliedIssueRevertUseCase.run({
            project,
            issues,
            allowedIssueAuthors,
          }),
        failures,
      );
      await this.runOperationIsolated(
        `wake owner-facing issues on an agent comment after the owner action for project ${project.url}`,
        () =>
          this.issueAgentCommentWakeUseCase.run({
            project,
            issues,
            allowedIssueAuthors,
          }),
        failures,
      );
      await this.runOperationIsolated(
        `revert closed/reopened Awaiting Owner issues for project ${project.url}`,
        async () => {
          await this.closedAwaitingOwnerIssueRevertUseCase.run({
            project,
            issues,
            allowedIssueAuthors,
          });
        },
        failures,
      );
      await this.runOperationIsolated(
        `revert conflicted issues for project ${project.url}`,
        () =>
          this.conflictedIssueRevertUseCase.run({
            projectUrl: input.projectUrl,
            allowedIssueAuthors,
          }),
        failures,
      );
      await this.runOperationIsolated(
        `revert not-ready review-queue issues for project ${project.url}`,
        () =>
          this.revertNotReadyReviewQueueIssueUseCase.run({
            projectUrl: input.projectUrl,
            manager: input.manager,
            labelsAsLlmAgentName,
            labelsNotRequiringPullRequest: input.labelsNotRequiringPullRequest,
            changeTargetPathAliases: input.changeTargetPathAliases,
            allowedIssueAuthors,
            developerAgentNames: input.developerAgentNames,
            evaluatedAt: now,
          }),
        failures,
      );
      const dailySecurityScanUseCase = this.dailySecurityScanUseCase;
      const dailySecurityScan = input.dailySecurityScan;
      if (dailySecurityScanUseCase !== null && dailySecurityScan) {
        await this.runOperationIsolated(
          `run daily security scan for project ${project.url}`,
          () =>
            dailySecurityScanUseCase.run({
              targetDates: targetDateTimes,
              org: input.org,
              manager: input.manager,
              dailySecurityScan,
              repositories: input.projectScope?.repositories ?? null,
            }),
          failures,
        );
      }
      if (startPreparation) {
        if (this.updateRateLimitCacheUseCase !== null) {
          await this.updateRateLimitCacheUseCase.run({
            nowEpochSeconds: Date.now() / 1000,
          });
        }
        if (startPreparation.preparationProcessCheckCommand) {
          const preparationProcessCheckCommand =
            startPreparation.preparationProcessCheckCommand;
          await this.runOperationIsolated(
            `revert orphaned preparation issues for project ${project.url}`,
            () =>
              this.revertOrphanedPreparationUseCase.run({
                projectUrl: input.projectUrl,
                preparationProcessCheckCommand,
                thresholdForAutoReject: input.thresholdForAutoReject ?? 3,
                thresholdForDispatchLoop: input.thresholdForDispatchLoop,
                awLogDirectoryPath: startPreparation.awLogDirectoryPath,
                awLogStaleThresholdMinutes:
                  startPreparation.awLogStaleThresholdMinutes,
                awaitingOwnerStatus:
                  startPreparation.awaitingOwnerStatus ?? undefined,
                labelsAsLlmAgentName,
                labelsNotRequiringPullRequest:
                  input.labelsNotRequiringPullRequest,
                allowedIssueAuthors,
                agents: input.agents ?? null,
                developerAgentNames: input.developerAgentNames ?? null,
              }),
            failures,
          );
        }
        await this.runOperationIsolated(
          `stop non-${PREPARATION_STATUS_NAME} worker scopes for project ${project.url}`,
          async () => {
            const { stoppedScopeUnitNames } =
              await this.nonPreparationWorkerScopeStopUseCase.run({
                issues,
                currentProjectOrg: input.org,
                project,
                ...(input.projectScope
                  ? { projectScope: input.projectScope }
                  : {}),
              });
            if (stoppedScopeUnitNames.length > 0) {
              console.log(
                `[HandleScheduledEvent] Stopped ${stoppedScopeUnitNames.length} worker scope(s) whose issue Status is not ${PREPARATION_STATUS_NAME} for project ${project.url}: ${stoppedScopeUnitNames.join(', ')}`,
              );
            }
          },
          failures,
        );
        if (startPreparation.autoRevertReopenedDoneEnabled) {
          await this.runOperationIsolated(
            `revert reopened Done issues for project ${project.url}`,
            async () => {
              await this.reopenedDoneIssueRevertUseCase.run({
                project,
                issues,
              });
            },
            failures,
          );
        }
        if (startPreparation.autoAdvanceQualityCheckEnabled) {
          await this.runOperationIsolated(
            `advance quality check items for project ${project.url}`,
            async () => {
              await this.qualityCheckAdvanceUseCase.run({
                project,
                issues,
                awaitingOwnerStatusName:
                  startPreparation.awaitingOwnerStatus ?? undefined,
                evaluatedAt: now,
              });
            },
            failures,
          );
        }
        await this.issueNoStatusUpdateUseCase.run({ project, issues });
      }
    } catch (error) {
      await dispatchCycle?.stop();
      throw error;
    }
    if (dispatchCycle === null) {
      if (slowSweepFailure !== null) {
        throw slowSweepFailure;
      }
      return { rotationOrder: null };
    }
    if (slowSweepFailure !== null) {
      dispatchCycle.prependFailure(slowSweepFailure);
    }
    return dispatchCycle.finish();
  };
  private runOperationIsolated = async (
    operationName: string,
    operation: () => Promise<void>,
    failures: string[],
  ): Promise<void> => {
    await this.runOperationIsolatedWithFailureHandler(
      operationName,
      operation,
      (description) => failures.push(description),
    );
  };

  private runOperationIsolatedWithErrors = async (
    operationName: string,
    operation: () => Promise<void>,
    failures: OperationFailure[],
  ): Promise<void> => {
    await this.runOperationIsolatedWithFailureHandler(
      operationName,
      operation,
      (description, error) => failures.push({ description, error }),
    );
  };

  private runOperationIsolatedWithFailureHandler = async (
    operationName: string,
    operation: () => Promise<void>,
    handleFailure: (description: string, error: unknown) => void,
  ): Promise<void> => {
    try {
      await operation();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `[HandleScheduledEvent] Failed to ${operationName}: ${message}`,
        error,
      );
      handleFailure(`${operationName}: ${message}`, error);
    }
  };

  runSlowSweepUseCases = async (
    input: Parameters<HandleScheduledEventUseCase['run']>[0],
    project: Project,
    issues: Issue[],
    cacheUsed: boolean,
    targetDateTimes: Date[],
    storyObjectMap: StoryObjectMap,
    now: Date,
    blockedIssueUrls: Set<string> = new Set<string>(),
    statusLabelUpdatedIssueUrls: Set<string> = new Set<string>(),
    onDependedIssueRestoreFinished: () => void = () => undefined,
  ): Promise<void> => {
    const failures: OperationFailure[] = [];
    const allowedIssueAuthors = resolveAllowedIssueAuthors({
      topLevel: input.allowedIssueAuthors,
      startPreparation: input.startPreparation?.allowedIssueAuthors,
    });
    await this.runOperationIsolatedWithErrors(
      `run action announcements for project ${project.url}`,
      () =>
        this.actionAnnouncementUseCase.run({
          targetDates: targetDateTimes,
          project,
          issues,
          cacheUsed,
          members: input.workingReport.members,
          manager: input.manager,
        }),
      failures,
    );
    await this.runOperationIsolatedWithErrors(
      `clear past next action date/hour for project ${project.url}`,
      () =>
        this.clearPastNextActionUseCase.run({
          targetDates: targetDateTimes,
          project,
          issues,
          cacheUsed,
        }),
      failures,
    );
    await this.runOperationIsolatedWithErrors(
      `clear depended issue URL for project ${project.url}`,
      () =>
        this.clearDependedIssueURLUseCase.run({
          project,
          issues,
          cacheUsed,
          allowedExternalRepoNameWithOwner:
            input.allowedDependencyRepoNameWithOwner ?? null,
        }),
      failures,
    );
    await this.runOperationIsolatedWithErrors(
      `close stale task pull requests for project ${project.url}`,
      () =>
        this.staleTaskPullRequestCloseUseCase.run({
          issues,
          evaluatedAt: now,
        }),
      failures,
    );
    await this.runOperationIsolatedWithErrors(
      `create estimation issue for project ${project.url}`,
      () =>
        this.createEstimationIssueUseCase.run({
          targetDates: targetDateTimes,
          project,
          issues,
          cacheUsed,
          manager: input.manager,
          org: input.org,
          repo: input.workingReport.repo,
          urlOfStoryView: input.urlOfStoryView,
          storyObjectMap: storyObjectMap,
        }),
      failures,
    );
    await this.runOperationIsolatedWithErrors(
      `change status by story color for project ${project.url}`,
      () =>
        this.changeStatusByStoryColorUseCase.run({
          project,
          org: input.org,
          repo: input.workingReport.repo,
          storyObjectMap: storyObjectMap,
          manager: input.manager,
          statusLabelUpdatedIssueUrls,
        }),
      failures,
    );
    await this.runOperationIsolatedWithErrors(
      `restore depended issue URL for project ${project.url}`,
      () =>
        this.dependedIssueURLRestoreUseCase.run({
          project,
          issues,
          allowedIssueAuthors,
          onIssueRestoreFailed: (issueUrl) => {
            blockedIssueUrls.add(issueUrl);
          },
        }),
      failures,
    );
    onDependedIssueRestoreFinished();
    await this.runOperationIsolatedWithErrors(
      `assign no-assignee issue to manager for project ${project.url}`,
      () =>
        this.assignNoAssigneeIssueToManagerUseCase.run({
          issues,
          manager: input.manager,
          cacheUsed,
          autoAssignManagerAuthors: input.autoAssignManagerAuthors ?? null,
          projectToAddSearchedIssues: project,
          queryToAddProjectEnabled: input.queryToAddProjectEnabled ?? false,
          queryToAddProject: input.queryToAddProject ?? null,
          queryToAddProjectExcludedRepositories:
            input.queryToAddProjectExcludedRepositories ?? null,
          queryToAddProjectExcludedAuthors:
            input.queryToAddProjectExcludedAuthors ?? null,
          queryToAddManagerAssignedIssues:
            input.queryToAddManagerAssignedIssues ?? null,
          addManagerAssignedIssuesFromAnyAuthor:
            input.addManagerAssignedIssuesFromAnyAuthor ?? false,
          projectScope: input.projectScope ?? null,
        }),
      failures,
    );
    if (failures.length > 0) {
      throw createErrorAggregate(
        failures.map(({ error }) => error),
        `Failed ${failures.length} operation(s) in runSlowSweepUseCases for project ${project.url}: ${failures.map(({ description }) => description).join('; ')}`,
      );
    }
  };
  static createTargetDateTimes = (from: Date, to: Date): Date[] => {
    const targetDateTimes: Date[] = [];
    if (from.getTime() > to.getTime()) {
      const targetDate = new Date(to);
      targetDate.setUTCSeconds(0);
      targetDate.setUTCMilliseconds(0);
      return [targetDate];
    }
    const targetDate = new Date(from);
    targetDate.setTime(targetDate.getTime() + 60 * 1000);
    targetDate.setUTCSeconds(0);
    targetDate.setUTCMilliseconds(0);
    while (
      targetDate.getTime() <= to.getTime() &&
      targetDateTimes.length < 300
    ) {
      targetDateTimes.push(new Date(targetDate));
      targetDate.setUTCMinutes(targetDate.getUTCMinutes() + 1);
    }
    return targetDateTimes;
  };
  runSpreadsheetOperation = async <T>(
    operation: 'read' | 'write',
    spreadsheetUrl: string,
    org: string,
    repo: string,
    manager: Member['name'],
    action: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await action();
    } catch (e) {
      if (!(e instanceof Error)) {
        throw e;
      }
      if (isTransientSpreadsheetApiError(e)) {
        console.warn(
          `[HandleScheduledEvent] Transient spreadsheet API error on ${operation} (${spreadsheetUrl}): ${e.name}: ${e.message}`,
        );
        throw e;
      }
      await this.issueRepository.createNewIssue(
        org,
        repo,
        `Error in HandleScheduledEvent / spreadsheet ${operation} failure`,
        `Spreadsheet URL: ${spreadsheetUrl}
Operation: ${operation}

${e.message}
\`\`\`
${e.stack}
\`\`\`
\`\`\`
${JSON.stringify(e)}
\`\`\`

`,
        [manager],
        ['error'],
      );
      throw e;
    }
  };
  findTargetDateAndUpdateLastExecutionDateTime = async (
    spreadsheetUrl: string,
    now: Date,
    org: string,
    repo: string,
    manager: Member['name'],
  ): Promise<Date[]> => {
    const sheetValues = await this.runSpreadsheetOperation(
      'read',
      spreadsheetUrl,
      org,
      repo,
      manager,
      () =>
        this.spreadsheetRepository.getSheet(
          spreadsheetUrl,
          'HandleScheduledEvent',
        ),
    );
    if (!sheetValues) {
      await this.runSpreadsheetOperation(
        'write',
        spreadsheetUrl,
        org,
        repo,
        manager,
        () =>
          this.spreadsheetRepository.updateCell(
            spreadsheetUrl,
            'HandleScheduledEvent',
            1,
            1,
            'LastExecutionDateTime',
          ),
      );
    }
    const lastExecutionDateTime =
      sheetValues && sheetValues[1] && sheetValues[1][2]
        ? new Date(sheetValues[1][2])
        : null;

    const targetDateTimes: Date[] = lastExecutionDateTime
      ? HandleScheduledEventUseCase.createTargetDateTimes(
          lastExecutionDateTime,
          now,
        )
      : [now];

    if (targetDateTimes.length === 0) {
      return targetDateTimes;
    }

    await this.runSpreadsheetOperation(
      'write',
      spreadsheetUrl,
      org,
      repo,
      manager,
      () =>
        this.spreadsheetRepository.updateCell(
          spreadsheetUrl,
          'HandleScheduledEvent',
          1,
          2,
          targetDateTimes[targetDateTimes.length - 1].toISOString(),
        ),
    );
    return targetDateTimes;
  };
  shouldRunSlowSweep = async (
    spreadsheetUrl: string,
    now: Date,
    org: string,
    repo: string,
    manager: Member['name'],
  ): Promise<boolean> => {
    const sheetValues = await this.runSpreadsheetOperation(
      'read',
      spreadsheetUrl,
      org,
      repo,
      manager,
      () =>
        this.spreadsheetRepository.getSheet(
          spreadsheetUrl,
          'HandleScheduledEvent',
        ),
    );
    const lastSlowSweepDateTime =
      sheetValues && sheetValues[1] && sheetValues[1][4]
        ? new Date(sheetValues[1][4])
        : null;
    const elapsedSeconds = lastSlowSweepDateTime
      ? (now.getTime() - lastSlowSweepDateTime.getTime()) / 1000
      : Infinity;
    if (elapsedSeconds < SLOW_SWEEP_INTERVAL_SECONDS) {
      return false;
    }
    await this.runSpreadsheetOperation(
      'write',
      spreadsheetUrl,
      org,
      repo,
      manager,
      () =>
        this.spreadsheetRepository.updateCell(
          spreadsheetUrl,
          'HandleScheduledEvent',
          1,
          3,
          'LastSlowSweepDateTime',
        ),
    );
    await this.runSpreadsheetOperation(
      'write',
      spreadsheetUrl,
      org,
      repo,
      manager,
      () =>
        this.spreadsheetRepository.updateCell(
          spreadsheetUrl,
          'HandleScheduledEvent',
          1,
          4,
          now.toISOString(),
        ),
    );
    return true;
  };
  storyIssues = async (input: {
    project: Project;
    issues: Issue[];
  }): Promise<StoryObjectMap> => {
    return buildStoryObjectMap(input);
  };
}
