import YAML from 'yaml';
import {
  queryToAddProjectExcludedAuthorsParse,
  queryToAddProjectExcludedRepositoriesParse,
  type ProjectRepositoryScope,
} from '../../../domain/services/projectRepositoryScope';
import fs from 'fs';
import os from 'os';
import { WorkerHostCredentialRejectedError } from '../../../domain/usecases/workerHostCredentialRejection';
import { writeSituationFile } from './situationFileWriter';
import {
  formatConsoleGeneratedAt,
  writeConsoleLists,
} from './consoleListsWriter';
import { readConsoleListsProjectSettings } from '../console/consoleListsProjectSettings';
import { writeDashboardRow } from './dashboardRowWriter';
import { writeMachineStatus } from './machineStatusWriter';
import { writeRemoteMachineStatus } from './remoteMachineStatusWriter';
import { writeTokenStatus } from './tokenStatusWriter';
import { writeCodexSevenDayWindowStatus } from './codexSevenDayWindowWriter';
import { writeCodexWorkerCountStatus } from './codexWorkerCountWriter';
import { FileSystemCodexRolloutRateLimitRepository } from '../../repositories/FileSystemCodexRolloutRateLimitRepository';
import { ProcCodexRunningWorkerRepository } from '../../repositories/ProcCodexRunningWorkerRepository';
import { handleSubscriptionDisabledTokens } from './subscriptionDisabledTokenHandler';
import { writeInTmuxByHumanData } from './inTmuxByHumanDataWriter';
import { fetchInTmuxByHumanLiveIssueStates } from '../../repositories/issue/GraphqlIssueLiveStateRepository';
import { cleanClosedIssueOwnerCallFiles } from './ownerCallFileCleaner';
import { reconcileInTmuxByHumanSessions } from './inTmuxByHumanSessionReconciler';
import { handleTokenExhaustionHandover } from './tokenExhaustionHandover';
import { cleanStaleTmuxSessions } from './staleTmuxSessionCleaner';
import { notifySilentTmuxSessions } from './notifySilentTmuxSessions';
import {
  resetDegeneratedTmuxSessions,
  DEFAULT_RESET_DEGENERATED_TMUX_SESSIONS_PARAMS,
} from './resetDegeneratedTmuxSessions';
import { writeRotationOrderFile } from './rotationOrderFileWriter';
import {
  fetchProjectReadmeWithCache,
  parseProjectReadmeConfig,
  type ProjectReadmeConfig,
} from '../cli/projectConfig';
import {
  loadPreparationWorkerSettings,
  loadSilentNotificationEnabled,
  loadStartPreparationFleetSettings,
  loadWorkflowImprovementIssueUrl,
  resolveFleetConfigFilePath,
} from '../cli/fleetConfig';
import { resolveScheduleMaxConcurrentWorkers } from '../cli/scheduleMaxConcurrentWorkers';
import { SystemDateRepository } from '../../repositories/SystemDateRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { GoogleSpreadsheetRepository } from '../../repositories/GoogleSpreadsheetRepository';
import { GraphqlProjectRepository } from '../../repositories/GraphqlProjectRepository';
import { ApiV3IssueRepository } from '../../repositories/issue/ApiV3IssueRepository';
import { RestIssueRepository } from '../../repositories/issue/RestIssueRepository';
import { GraphqlProjectItemRepository } from '../../repositories/issue/GraphqlProjectItemRepository';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import { createGithubAppReadTokenSource } from '../cli/githubAppTokenMinter';
import {
  type ChangedIssueStatusTransitionRecorder,
  HandleScheduledEventUseCase,
} from '../../../domain/usecases/HandleScheduledEventUseCase';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { projectCacheDirectory } from '../../repositories/localStorageCacheDirectory';
import {
  createStatusTransitionRecorder,
  statusTransitionSyncStateFilePathOf,
} from '../../repositories/statusTransitionRecorder';
import { NodeFileStatusSyncStateRepository } from '../../repositories/NodeFileStatusSyncStateRepository';
import { ActionAnnouncementUseCase } from '../../../domain/usecases/ActionAnnouncementUseCase';
import { SetWorkflowManagementIssueToStoryUseCase } from '../../../domain/usecases/SetWorkflowManagementIssueToStoryUseCase';
import { ClearPastNextActionDateHourUseCase } from '../../../domain/usecases/ClearPastNextActionDateHourUseCase';
import { Issue } from '../../../domain/entities/Issue';
import { Project } from '../../../domain/entities/Project';

import { ClearDependedIssueURLUseCase } from '../../../domain/usecases/ClearDependedIssueURLUseCase';
import { SetDependedIssueUrlForOpenTaskPRsUseCase } from '../../../domain/usecases/SetDependedIssueUrlForOpenTaskPRsUseCase';
import { StaleTaskPullRequestCloseUseCase } from '../../../domain/usecases/StaleTaskPullRequestCloseUseCase';
import { CreateEstimationIssueUseCase } from '../../../domain/usecases/CreateEstimationIssueUseCase';
import { ChangeStatusByStoryColorUseCase } from '../../../domain/usecases/ChangeStatusByStoryColorUseCase';
import { DependedIssueURLRestoreUseCase } from '../../../domain/usecases/DependedIssueURLRestoreUseCase';
import { SetNoStoryIssueToStoryUseCase } from '../../../domain/usecases/SetNoStoryIssueToStoryUseCase';
import { CreateNewStoryByLabelUseCase } from '../../../domain/usecases/CreateNewStoryByLabelUseCase';
import { AssignNoAssigneeIssueToManagerUseCase } from '../../../domain/usecases/AssignNoAssigneeIssueToManagerUseCase';
import { UpdateIssueStatusByLabelUseCase } from '../../../domain/usecases/UpdateIssueStatusByLabelUseCase';
import { IssueNoStatusUpdateUseCase } from '../../../domain/usecases/IssueNoStatusUpdateUseCase';
import { StartPreparationUseCase } from '../../../domain/usecases/StartPreparationUseCase';
import { NodeLocalCommandRunner } from '../../repositories/NodeLocalCommandRunner';
import { LocalCommandDispatchHostLoadRepository } from '../../repositories/LocalCommandDispatchHostLoadRepository';
import { CliGitHubGraphqlRateLimitRepository } from '../../repositories/CliGitHubGraphqlRateLimitRepository';
import { AwLogIssueLatestSessionBranchRepository } from '../../repositories/AwLogIssueLatestSessionBranchRepository';
import { FileSystemPreviousDispatchOauthTokenRepository } from '../../repositories/FileSystemPreviousDispatchOauthTokenRepository';
import { resolveCacheDirectory } from './OauthTokenSelectHandler';
import { previousDispatchRecordPathOf } from './previousDispatchOauthToken';
import {
  FileSystemAgentDefinitionRepository,
  resolveAgentDefinitionsDirectoryPath,
} from '../../repositories/FileSystemAgentDefinitionRepository';
import { ProcTakeOwnershipSpawnRepository } from '../../repositories/ProcTakeOwnershipSpawnRepository';
import { ProxyClaudeTokenUsageRepository } from '../../repositories/ProxyClaudeTokenUsageRepository';
import { ProxyRateLimitCacheRepository } from '../../repositories/ProxyRateLimitCacheRepository';
import { UpdateRateLimitCacheUseCase } from '../../../domain/usecases/UpdateRateLimitCacheUseCase';
import { RevertOrphanedPreparationUseCase } from '../../../domain/usecases/RevertOrphanedPreparationUseCase';
import { NonPreparationWorkerScopeStopUseCase } from '../../../domain/usecases/NonPreparationWorkerScopeStopUseCase';
import { NodeTmuxSessionRepository } from '../../repositories/NodeTmuxSessionRepository';
import { RevertNotReadyReviewQueueIssueUseCase } from '../../../domain/usecases/RevertNotReadyReviewQueueIssueUseCase';
import { AgentDesignationLabelAdoptUseCase } from '../../../domain/usecases/AgentDesignationLabelAdoptUseCase';
import { GitHubIssueCommentRepository } from '../../repositories/GitHubIssueCommentRepository';
import { ProjectRequiredFieldCreateUseCase } from '../../../domain/usecases/ProjectRequiredFieldCreateUseCase';
import { SetupTowerDefenceProjectUseCase } from '../../../domain/usecases/SetupTowerDefenceProjectUseCase';
import { BrowserGitHubProjectRepository } from '../../repositories/BrowserGitHubProjectRepository';
import { DailySecurityScanUseCase } from '../../../domain/usecases/DailySecurityScanUseCase';
import { QualityCheckAdvanceUseCase } from '../../../domain/usecases/QualityCheckAdvanceUseCase';
import { ReopenedDoneIssueRevertUseCase } from '../../../domain/usecases/ReopenedDoneIssueRevertUseCase';
import { ClosedStoryIssueReopenUseCase } from '../../../domain/usecases/ClosedStoryIssueReopenUseCase';
import { ConflictedIssueRevertUseCase } from '../../../domain/usecases/ConflictedIssueRevertUseCase';
import { OwnerRepliedIssueRevertUseCase } from '../../../domain/usecases/OwnerRepliedIssueRevertUseCase';
import { IssueAgentCommentWakeUseCase } from '../../../domain/usecases/IssueAgentCommentWakeUseCase';
import { RecentlyUpdatedAgentCommentWakeUseCase } from '../../../domain/usecases/RecentlyUpdatedAgentCommentWakeUseCase';
import { GitHubRecentCommentListingRepository } from '../../repositories/GitHubRecentCommentListingRepository';
import { FileSystemAgentCommentWakeLogRepository } from '../../repositories/FileSystemAgentCommentWakeLogRepository';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import {
  AGENT_COMMENT_WAKE_INTERVAL_MILLISECONDS,
  startAgentCommentWakeLoop,
} from './agentCommentWakeLoop';
import { ClosedAwaitingOwnerIssueRevertUseCase } from '../../../domain/usecases/ClosedAwaitingOwnerIssueRevertUseCase';
import { KyHttpRepository } from '../../repositories/KyHttpRepository';
import { FileSystemKevReportWatermarkRepository } from '../../repositories/FileSystemKevReportWatermarkRepository';
import { FileSystemDailySecurityScanRunLogRepository } from '../../repositories/FileSystemDailySecurityScanRunLogRepository';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  FAILED_PREPARATION_STATUS_NAME,
  PREPARATION_STATUS_NAME,
} from '../../../domain/entities/WorkflowStatus';
import {
  clearWorkerHostCredentialAlert,
  writeWorkerHostCredentialAlert,
} from './workerHostCredentialAlertFile';

export class ScheduledEventHandlerInputValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScheduledEventHandlerInputValidationError';
  }
}

const DEFAULT_DASHBOARD_DATA_DIR: string | null = null;

const readSilentSeconds = (
  configValue: number | undefined,
  envValue: string | undefined,
  defaultValue: number,
): number => {
  if (configValue !== undefined) {
    return configValue;
  }
  if (envValue !== undefined) {
    const parsed = Number(envValue);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return defaultValue;
};

const githubAppPrivateKeyPathsOf = (input: unknown): string[] => {
  if (
    typeof input !== 'object' ||
    input === null ||
    !('githubAppPrivateKeyPaths' in input) ||
    input.githubAppPrivateKeyPaths === undefined
  )
    return [];
  const paths = input.githubAppPrivateKeyPaths;
  if (
    Array.isArray(paths) &&
    paths.every((path): path is string => typeof path === 'string')
  )
    return paths;
  throw new Error(
    'githubAppPrivateKeyPaths must be a list of GitHub App private key file paths',
  );
};

export class HandleScheduledEventUseCaseHandler {
  constructor(
    private readonly projectScopeOf: (
      configFilePath: string,
    ) => ProjectRepositoryScope | null = () => null,
  ) {}

  handle = async (
    configFilePath: string,
    verbose: boolean,
    inTmuxProjectOrderOverride: string[] | null = null,
  ) => {
    const agentCommentWakeStop: { current: (() => Promise<void>) | null } = {
      current: null,
    };
    try {
      return await this.handleScheduled(
        configFilePath,
        verbose,
        inTmuxProjectOrderOverride,
        (stop) => {
          agentCommentWakeStop.current = stop;
        },
      );
    } finally {
      await agentCommentWakeStop.current?.();
    }
  };

  private handleScheduled = async (
    configFilePath: string,
    _verbose: boolean,
    inTmuxProjectOrderOverride: string[] | null,
    onAgentCommentWakeStarted: (stop: () => Promise<void>) => void,
  ): Promise<{
    project: Project;
    issues: Issue[];
    cacheUsed: boolean;
    targetDateTimes: Date[];
  } | null> => {
    const configFileContent = fs.readFileSync(configFilePath, 'utf8');
    const input: unknown = YAML.parse(configFileContent);
    if (
      typeof input === 'object' &&
      input !== null &&
      'disabled' in input &&
      input.disabled
    ) {
      return null;
    }
    type inputType = Omit<
      Parameters<HandleScheduledEventUseCase['run']>[0],
      'allowedIssueAuthors' | 'autoAssignManagerAuthors'
    > & {
      allowedIssueAuthors?: string | string[] | null;
      autoAssignManagerAuthors?: string | string[] | null;
      claudeCodeOauthTokenListJsonPath?: string;
      consoleDataOutputDir?: string;
      dashboardDataDir?: string;
      disks?: { title: string; mountpoint: string }[];
      workerHostsPath?: string;
      localHostName?: string;
      workflowBlockerStoryName?: string;
      defaultTaskNameWithOwner?: string;
      inTmuxDataOutputDir?: string;
      newIssueRepo?: string;
      inTmuxConsoleBaseUrl?: string;
      inTmuxConsoleToken?: string;
      inTmuxProjectOrder?: string[];
      inTmuxLauncherCommand?: string;
      tokenExhaustionHandoverEnabled?: boolean;
      tokenExhaustionHandoverMessage?: string;
      tokenExhaustionHandoverBareNameLeaderMessage?: string;
      tokenRateLimitSnapshotBaseDir?: string;
      tokenExhaustionHandoverActionCooldownSeconds?: number;
      tokenExhaustionHandoverStateFilePath?: string;
      silentNotificationEnabled?: boolean;
      outputDegenerationResetEnabled?: boolean;
      outputDegenerationWarningMessage?: string;
      outputDegenerationGraceSeconds?: number;
      outputDegenerationCooldownSeconds?: number;
      outputDegenerationCooldownStateFilePath?: string;
      credentials: {
        manager: {
          github: {
            token: string;
          };
          slack: {
            userToken: string;
          };
          googleServiceAccount: {
            serviceAccountKey: string;
          };
        };
        bot: {
          github: {
            token: string;
          };
        };
      };
    };

    const isInputType = (v: unknown): v is inputType => {
      if (typeof v !== 'object' || v === null) return false;
      if (
        !('credentials' in v) ||
        typeof v.credentials !== 'object' ||
        v.credentials === null
      )
        return false;
      const credentials = v.credentials;
      if (
        !('manager' in credentials) ||
        typeof credentials.manager !== 'object' ||
        credentials.manager === null
      )
        return false;
      const manager = credentials.manager;
      if (
        !('github' in manager) ||
        typeof manager.github !== 'object' ||
        manager.github === null
      )
        return false;
      if (
        !('token' in manager.github) ||
        typeof manager.github.token !== 'string'
      )
        return false;
      if (
        !('slack' in manager) ||
        typeof manager.slack !== 'object' ||
        manager.slack === null
      )
        return false;
      if (
        !('userToken' in manager.slack) ||
        typeof manager.slack.userToken !== 'string'
      )
        return false;
      if (
        !('googleServiceAccount' in manager) ||
        typeof manager.googleServiceAccount !== 'object' ||
        manager.googleServiceAccount === null
      )
        return false;
      if (
        !('serviceAccountKey' in manager.googleServiceAccount) ||
        typeof manager.googleServiceAccount.serviceAccountKey !== 'string'
      )
        return false;
      if (
        !('bot' in credentials) ||
        typeof credentials.bot !== 'object' ||
        credentials.bot === null
      )
        return false;
      const bot = credentials.bot;
      if (
        !('github' in bot) ||
        typeof bot.github !== 'object' ||
        bot.github === null
      )
        return false;
      if (!('token' in bot.github) || typeof bot.github.token !== 'string')
        return false;
      return true;
    };

    const missingOrInvalidCredentialFieldPaths = (v: unknown): string[] => {
      const paths: string[] = [];
      const credentials =
        typeof v === 'object' && v !== null && 'credentials' in v
          ? v.credentials
          : null;
      const manager =
        typeof credentials === 'object' &&
        credentials !== null &&
        'manager' in credentials
          ? credentials.manager
          : null;
      const managerGithub =
        typeof manager === 'object' && manager !== null && 'github' in manager
          ? manager.github
          : null;
      if (!(
        typeof managerGithub === 'object' &&
        managerGithub !== null &&
        'token' in managerGithub &&
        typeof managerGithub.token === 'string'
      )) {
        paths.push('credentials.manager.github.token');
      }
      const managerSlack =
        typeof manager === 'object' && manager !== null && 'slack' in manager
          ? manager.slack
          : null;
      if (!(
        typeof managerSlack === 'object' &&
        managerSlack !== null &&
        'userToken' in managerSlack &&
        typeof managerSlack.userToken === 'string'
      )) {
        paths.push('credentials.manager.slack.userToken');
      }
      const managerGoogleServiceAccount =
        typeof manager === 'object' &&
        manager !== null &&
        'googleServiceAccount' in manager
          ? manager.googleServiceAccount
          : null;
      if (!(
        typeof managerGoogleServiceAccount === 'object' &&
        managerGoogleServiceAccount !== null &&
        'serviceAccountKey' in managerGoogleServiceAccount &&
        typeof managerGoogleServiceAccount.serviceAccountKey === 'string'
      )) {
        paths.push(
          'credentials.manager.googleServiceAccount.serviceAccountKey',
        );
      }
      const bot =
        typeof credentials === 'object' &&
        credentials !== null &&
        'bot' in credentials
          ? credentials.bot
          : null;
      const botGithub =
        typeof bot === 'object' && bot !== null && 'github' in bot
          ? bot.github
          : null;
      if (!(
        typeof botGithub === 'object' &&
        botGithub !== null &&
        'token' in botGithub &&
        typeof botGithub.token === 'string'
      )) {
        paths.push('credentials.bot.github.token');
      }
      return paths;
    };

    if (!isInputType(input)) {
      throw new ScheduledEventHandlerInputValidationError(
        `Invalid input: required credential fields are missing or invalid: ${missingOrInvalidCredentialFieldPaths(input).join(', ')}`,
      );
    }

    const queryToAddProjectExcludedRepositories =
      queryToAddProjectExcludedRepositoriesParse(
        input.queryToAddProjectExcludedRepositories,
      );
    const queryToAddProjectExcludedAuthors =
      queryToAddProjectExcludedAuthorsParse(
        input.queryToAddProjectExcludedAuthors,
      );

    const localStorageRepository = new LocalStorageRepository();
    const cachePath = projectCacheDirectory(input.projectName);
    const localStorageCacheRepository = new LocalStorageCacheRepository(
      localStorageRepository,
      cachePath,
    );

    const managerToken = input.credentials.manager.github.token;
    const readme = await fetchProjectReadmeWithCache(
      input.projectUrl,
      managerToken,
      localStorageCacheRepository,
    );
    const readmeConfig: ProjectReadmeConfig = readme
      ? parseProjectReadmeConfig(readme, input.projectUrl)
      : {};

    const fleetConfigFilePath = resolveFleetConfigFilePath(null);
    const scheduleMaxConcurrentWorkers =
      resolveScheduleMaxConcurrentWorkers(fleetConfigFilePath);
    const startPreparationFleetSettings =
      loadStartPreparationFleetSettings(fleetConfigFilePath);
    const workflowImprovementIssueUrl =
      loadWorkflowImprovementIssueUrl(fleetConfigFilePath);
    const statusTransitionRecorder: ChangedIssueStatusTransitionRecorder = {
      recordChangedIssueUrls: (recordInput) =>
        createStatusTransitionRecorder({
          projectName: input.projectName,
          ghToken: managerToken,
          loadGraphqlRateLimitFloor: () => recordInput.graphqlRateLimitFloor,
        }).recordChangedIssueUrls(recordInput),
    };
    const statusTransitionSyncStateRepository =
      new NodeFileStatusSyncStateRepository(
        statusTransitionSyncStateFilePathOf(input.projectName),
      );

    const allowedDependencyRepoNameWithOwner = (() => {
      if (!workflowImprovementIssueUrl) return null;
      const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\//.exec(
        workflowImprovementIssueUrl,
      );
      return match ? match[1] : null;
    })();

    const normalizeAllowedIssueAuthors = (
      value: string | string[] | null | undefined,
    ): string[] | null => {
      if (value === null || value === undefined) {
        return null;
      }
      if (Array.isArray(value)) {
        return value;
      }
      return value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    };

    const mergedInput = {
      ...input,
      queryToAddProjectExcludedRepositories,
      queryToAddProjectExcludedAuthors,
      allowedIssueAuthors: normalizeAllowedIssueAuthors(
        input.allowedIssueAuthors,
      ),
      autoAssignManagerAuthors: normalizeAllowedIssueAuthors(
        input.autoAssignManagerAuthors ?? input.allowedIssueAuthors,
      ),
      claudeCodeOauthTokenListJsonPath: input.claudeCodeOauthTokenListJsonPath,
      thresholdForAutoReject:
        readmeConfig.thresholdForAutoReject ?? input.thresholdForAutoReject,
      thresholdForDispatchLoop:
        readmeConfig.thresholdForDispatchLoop ?? input.thresholdForDispatchLoop,
      developerAgentNames:
        readmeConfig.developerAgentNames ?? input.developerAgentNames ?? null,
      startPreparation: input.startPreparation
        ? {
            ...input.startPreparation,
            defaultAgentName: input.startPreparation.defaultAgentName,
            defaultLlmModelName: input.startPreparation.defaultLlmModelName,
            defaultLlmAgentName:
              readmeConfig.defaultLlmAgentName ??
              input.startPreparation.defaultLlmAgentName,
            maximumPreparingIssuesCount:
              readmeConfig.maximumPreparingIssuesCount ??
              input.startPreparation.maximumPreparingIssuesCount ??
              startPreparationFleetSettings.maximumPreparingIssuesCount,
            maxConcurrentWorkers:
              scheduleMaxConcurrentWorkers.maxConcurrentWorkers,
            utilizationPercentageThreshold:
              readmeConfig.utilizationPercentageThreshold ??
              input.startPreparation.utilizationPercentageThreshold,
            allowedIssueAuthors: input.startPreparation.allowedIssueAuthors,
            preparationProcessCheckCommand:
              input.startPreparation.preparationProcessCheckCommand,
            codexHomeCandidates: input.startPreparation.codexHomeCandidates,
          }
        : input.startPreparation,
    };

    type EffectiveConfigValue = string | number | null | undefined;

    const resolveConfigSource = (
      readmeValue: EffectiveConfigValue,
      configFileValue: EffectiveConfigValue,
    ): 'readmeOverride' | 'configFile' | 'unset (default)' => {
      if (readmeValue !== undefined && readmeValue !== null) {
        return 'readmeOverride';
      }
      if (configFileValue !== undefined && configFileValue !== null) {
        return 'configFile';
      }
      return 'unset (default)';
    };

    const formatEffectiveConfig = (
      value: EffectiveConfigValue,
      readmeValue: EffectiveConfigValue,
      configFileValue: EffectiveConfigValue,
    ): string =>
      `${value ?? 'null'} (source: ${resolveConfigSource(readmeValue, configFileValue)})`;

    console.log(
      `Effective maximumPreparingIssuesCount: ${formatEffectiveConfig(
        mergedInput.startPreparation?.maximumPreparingIssuesCount,
        readmeConfig.maximumPreparingIssuesCount,
        input.startPreparation?.maximumPreparingIssuesCount,
      )}`,
    );
    console.log(
      `Effective defaultLlmModelName: ${formatEffectiveConfig(
        mergedInput.startPreparation?.defaultLlmModelName,
        undefined,
        input.startPreparation?.defaultLlmModelName,
      )}`,
    );
    console.log(
      `Effective defaultAgentName: ${formatEffectiveConfig(
        mergedInput.startPreparation?.defaultAgentName,
        undefined,
        input.startPreparation?.defaultAgentName,
      )}`,
    );
    const llmModelNameByAgentNameText =
      startPreparationFleetSettings.llmModelNameByAgentName === null
        ? 'null'
        : JSON.stringify(startPreparationFleetSettings.llmModelNameByAgentName);
    console.log(
      `Effective llmModelNameByAgentName: ${llmModelNameByAgentNameText} (source: ${fleetConfigFilePath === null ? 'built-in default' : 'fleetConfig'})`,
    );
    console.log(
      `Effective maxConcurrentWorkers: ${scheduleMaxConcurrentWorkers.maxConcurrentWorkers} (source: ${scheduleMaxConcurrentWorkers.source})`,
    );

    const systemDateRepository = new SystemDateRepository();
    const googleSpreadsheetRepository = new GoogleSpreadsheetRepository(
      localStorageRepository,
      input.credentials.manager.googleServiceAccount.serviceAccountKey,
    );
    const githubRepositoryParams: readonly [LocalStorageRepository, string] = [
      localStorageRepository,
      input.credentials.bot.github.token,
    ];
    const readTokenSource = createGithubAppReadTokenSource(
      githubAppPrivateKeyPathsOf(input),
    );
    const projectRepository = new GraphqlProjectRepository(
      ...githubRepositoryParams,
      localStorageCacheRepository,
    );
    const apiV3IssueRepository = new ApiV3IssueRepository(
      ...githubRepositoryParams,
      readTokenSource,
    );
    const restIssueRepository = new RestIssueRepository(
      ...githubRepositoryParams,
      readTokenSource,
    );
    const graphqlProjectItemRepository = new GraphqlProjectItemRepository(
      ...githubRepositoryParams,
    );
    const issueRepository = new ApiV3CheerioRestIssueRepository(
      apiV3IssueRepository,
      restIssueRepository,
      graphqlProjectItemRepository,
      localStorageCacheRepository,
      projectRepository,
      systemDateRepository,
      ...githubRepositoryParams,
      undefined,
      readTokenSource,
    );
    const browserGitHubProjectRepository = new BrowserGitHubProjectRepository(
      process.env.GITHUB_USERNAME,
      process.env.GITHUB_PASSWORD,
      process.env.GITHUB_TOTP_SECRET,
    );
    const projectRequiredFieldCreateUseCase =
      new ProjectRequiredFieldCreateUseCase(
        projectRepository,
        browserGitHubProjectRepository,
      );
    const issueCommentRepository = new GitHubIssueCommentRepository(
      input.credentials.bot.github.token,
      localStorageCacheRepository,
    );
    let projectIdLoad: Promise<string> | null = null;
    const projectIdOf = (): Promise<string> => {
      if (projectIdLoad === null) {
        projectIdLoad = projectRepository
          .findProjectIdByUrl(input.projectUrl)
          .then((projectId) => {
            if (projectId === null)
              throw new Error(`project not found: ${input.projectUrl}`);
            return projectId;
          })
          .catch((error: unknown) => {
            projectIdLoad = null;
            throw error;
          });
      }
      return projectIdLoad;
    };
    const agentCommentWakeUseCase = new RecentlyUpdatedAgentCommentWakeUseCase({
      readBoard: async () => {
        const cached = await new ProjectIssuesCacheRepository(
          localStorageCacheRepository,
        ).read(await projectIdOf());
        return cached === null
          ? null
          : { project: cached.project, issues: cached.issues };
      },
      listRecentComments: new GitHubRecentCommentListingRepository(
        input.credentials.bot.github.token,
      ).listRecentComments,
      allowedIssueAuthors: normalizeAllowedIssueAuthors(
        input.allowedIssueAuthors,
      ),
      issueRepository,
      issueCommentRepository,
      logError: (message) => console.error(message),
      nowMs: () => Date.now(),
      wakeLog: new FileSystemAgentCommentWakeLogRepository(),
    });
    onAgentCommentWakeStarted(
      startAgentCommentWakeLoop({
        run: agentCommentWakeUseCase.run,
        intervalMilliseconds: AGENT_COMMENT_WAKE_INTERVAL_MILLISECONDS,
        logError: (message) => console.error(message),
      }),
    );
    const setupTowerDefenceProjectUseCase = new SetupTowerDefenceProjectUseCase(
      projectRepository,
      issueRepository,
      browserGitHubProjectRepository,
    );
    const actionAnnouncement = new ActionAnnouncementUseCase(issueRepository);
    const setWorkflowManagementIssueToStoryUseCase =
      new SetWorkflowManagementIssueToStoryUseCase(issueRepository);
    const clearPastNextActionUseCase = new ClearPastNextActionDateHourUseCase(
      issueRepository,
    );
    const clearDependedIssueURLUseCase = new ClearDependedIssueURLUseCase(
      issueRepository,
    );
    const setDependedIssueUrlForOpenTaskPRsUseCase =
      new SetDependedIssueUrlForOpenTaskPRsUseCase(issueRepository);
    const staleTaskPullRequestCloseUseCase =
      new StaleTaskPullRequestCloseUseCase(issueRepository);
    const createEstimationIssueUseCase = new CreateEstimationIssueUseCase(
      issueRepository,
      systemDateRepository,
    );
    const changeStatusByStoryColorUseCase = new ChangeStatusByStoryColorUseCase(
      systemDateRepository,
      issueRepository,
    );
    const dependedIssueURLRestoreUseCase = new DependedIssueURLRestoreUseCase(
      issueRepository,
    );

    const setNoStoryIssueToStoryUseCase = new SetNoStoryIssueToStoryUseCase(
      issueRepository,
    );
    const createNewStoryByLabel = new CreateNewStoryByLabelUseCase(
      projectRepository,
      issueRepository,
    );
    const assignNoAssigneeIssueToManagerUseCase =
      new AssignNoAssigneeIssueToManagerUseCase(issueRepository);
    const updateIssueStatusByLabelUseCase = new UpdateIssueStatusByLabelUseCase(
      issueRepository,
    );
    const issueNoStatusUpdateUseCase = new IssueNoStatusUpdateUseCase(
      issueRepository,
    );
    const nodeLocalCommandRunner = new NodeLocalCommandRunner();
    const claudeTokenUsageRepository = new ProxyClaudeTokenUsageRepository(
      mergedInput.claudeCodeOauthTokenListJsonPath ?? null,
    );
    const startPreparationUseCase = new StartPreparationUseCase(
      projectRepository,
      issueRepository,
      nodeLocalCommandRunner,
      claudeTokenUsageRepository,
      new ProcTakeOwnershipSpawnRepository(),
      new CliGitHubGraphqlRateLimitRepository(nodeLocalCommandRunner),
      new AwLogIssueLatestSessionBranchRepository(
        mergedInput.startPreparation?.awLogDirectoryPath ?? null,
      ),
      undefined,
      new FileSystemAgentDefinitionRepository(
        resolveAgentDefinitionsDirectoryPath(
          mergedInput.startPreparation?.agentDefinitionsDirectoryPath,
        ),
      ),
      new FileSystemPreviousDispatchOauthTokenRepository(
        previousDispatchRecordPathOf(resolveCacheDirectory(null)),
      ),
      os.hostname(),
      new LocalCommandDispatchHostLoadRepository(nodeLocalCommandRunner),
    );
    const proxyRateLimitCacheRepository = new ProxyRateLimitCacheRepository(
      mergedInput.claudeCodeOauthTokenListJsonPath ?? null,
    );
    const updateRateLimitCacheUseCase = mergedInput.startPreparation
      ? new UpdateRateLimitCacheUseCase(proxyRateLimitCacheRepository)
      : null;
    const revertOrphanedPreparationUseCase =
      new RevertOrphanedPreparationUseCase(
        projectRepository,
        issueRepository,
        issueCommentRepository,
        nodeLocalCommandRunner,
      );
    const nonPreparationWorkerScopeStopUseCase =
      new NonPreparationWorkerScopeStopUseCase(
        new NodeTmuxSessionRepository(nodeLocalCommandRunner),
        issueRepository,
      );
    const conflictedIssueRevertUseCase = new ConflictedIssueRevertUseCase(
      projectRepository,
      issueRepository,
      issueCommentRepository,
    );
    const ownerRepliedIssueRevertUseCase = new OwnerRepliedIssueRevertUseCase(
      issueRepository,
      issueCommentRepository,
    );
    const issueAgentCommentWakeUseCase = new IssueAgentCommentWakeUseCase({
      issueRepository,
      issueCommentRepository,
      wakeLog: new FileSystemAgentCommentWakeLogRepository(),
    });
    const closedAwaitingOwnerIssueRevertUseCase =
      new ClosedAwaitingOwnerIssueRevertUseCase(
        issueRepository,
        issueCommentRepository,
      );
    const revertNotReadyReviewQueueIssueUseCase =
      new RevertNotReadyReviewQueueIssueUseCase(
        projectRepository,
        issueRepository,
        issueCommentRepository,
      );
    const agentDesignationLabelAdoptUseCase =
      new AgentDesignationLabelAdoptUseCase(projectRepository, issueRepository);

    const dailySecurityScanUseCase = mergedInput.dailySecurityScan
      ? new DailySecurityScanUseCase(
          nodeLocalCommandRunner,
          issueRepository,
          new KyHttpRepository(),
          new FileSystemKevReportWatermarkRepository(),
          new FileSystemDailySecurityScanRunLogRepository(),
        )
      : null;

    const qualityCheckAdvanceUseCase = new QualityCheckAdvanceUseCase(
      issueRepository,
    );

    const reopenedDoneIssueRevertUseCase = new ReopenedDoneIssueRevertUseCase(
      issueRepository,
    );

    const closedStoryIssueReopenUseCase = new ClosedStoryIssueReopenUseCase(
      issueRepository,
    );

    const handleScheduledEventUseCase = new HandleScheduledEventUseCase(
      projectRequiredFieldCreateUseCase,
      setupTowerDefenceProjectUseCase,
      actionAnnouncement,
      setWorkflowManagementIssueToStoryUseCase,
      clearPastNextActionUseCase,
      clearDependedIssueURLUseCase,
      setDependedIssueUrlForOpenTaskPRsUseCase,
      staleTaskPullRequestCloseUseCase,
      createEstimationIssueUseCase,
      changeStatusByStoryColorUseCase,
      dependedIssueURLRestoreUseCase,
      setNoStoryIssueToStoryUseCase,
      createNewStoryByLabel,
      assignNoAssigneeIssueToManagerUseCase,
      updateIssueStatusByLabelUseCase,
      issueNoStatusUpdateUseCase,
      startPreparationUseCase,
      revertOrphanedPreparationUseCase,
      nonPreparationWorkerScopeStopUseCase,
      conflictedIssueRevertUseCase,
      ownerRepliedIssueRevertUseCase,
      closedAwaitingOwnerIssueRevertUseCase,
      revertNotReadyReviewQueueIssueUseCase,
      agentDesignationLabelAdoptUseCase,
      updateRateLimitCacheUseCase,
      dailySecurityScanUseCase,
      qualityCheckAdvanceUseCase,
      reopenedDoneIssueRevertUseCase,
      closedStoryIssueReopenUseCase,
      systemDateRepository,
      googleSpreadsheetRepository,
      projectRepository,
      issueRepository,
      issueAgentCommentWakeUseCase,
      undefined,
      statusTransitionRecorder,
      statusTransitionSyncStateRepository,
    );

    const dashboardDataDir =
      mergedInput.dashboardDataDir ?? DEFAULT_DASHBOARD_DATA_DIR;

    const afterIssuesFetched = async (
      project: Project,
      issues: Issue[],
    ): Promise<void> => {
      try {
        const issuesFetchedAt = issueRepository.getLastIssuesFetchedAt(
          project.id,
        );
        if (issuesFetchedAt === null) {
          throw new Error(
            `No GitHub read time recorded for the project the console lists describe. projectId: ${project.id}`,
          );
        }
        const consoleListsSettings =
          readConsoleListsProjectSettings(configFilePath);
        writeConsoleLists({
          consoleDataOutputDir: mergedInput.consoleDataOutputDir ?? null,
          pjcode: input.projectName,
          assigneeLogin: consoleListsSettings.manager,
          project,
          issues,
          generatedAt: formatConsoleGeneratedAt(new Date(issuesFetchedAt)),
          workflowBlockerStoryName:
            consoleListsSettings.workflowBlockerStoryName,
          consoleVisibleAssigneeLogins:
            consoleListsSettings.consoleVisibleAssigneeLogins,
          urlOfStoryView: consoleListsSettings.urlOfStoryView,
          defaultTaskNameWithOwner:
            consoleListsSettings.defaultTaskNameWithOwner,
        });
      } catch (error) {
        console.error(
          `Failed to write console lists: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        await writeRemoteMachineStatus({
          dashboardDataDir,
          workerHostsPath: mergedInput.workerHostsPath ?? null,
          reportError: (message) => console.error(message),
        });
      } catch (error) {
        console.error(
          `Failed to write remote machine status: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        const storyColorMap = new Map<string, string>(
          (project.story?.stories ?? []).map((story): [string, string] => [
            story.id,
            story.color,
          ]),
        );
        writeDashboardRow({
          dashboardDataDir,
          pjcode: input.projectName,
          assigneeLogin: input.manager,
          issues,
          storyColorMap,
          allIssuesCacheDir: `${cachePath}/allIssues-${project.id}`,
        });
      } catch (error) {
        console.error(
          `Failed to write dashboard row: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    };

    let result;
    try {
      result = await handleScheduledEventUseCase.run({
        ...mergedInput,
        projectScope: this.projectScopeOf(configFilePath),
        loadStatusTransitionGraphqlRateLimitFloor: () =>
          loadPreparationWorkerSettings(fleetConfigFilePath)
            .graphqlRateLimitFloor,
        afterIssuesFetched,
        allowedDependencyRepoNameWithOwner,
        llmModelNameByAgentName:
          startPreparationFleetSettings.llmModelNameByAgentName,
      });
    } catch (error) {
      if (error instanceof WorkerHostCredentialRejectedError) {
        const consoleDataOutputDir = mergedInput.consoleDataOutputDir ?? null;
        if (consoleDataOutputDir === null) {
          console.error('consoleDataOutputDir is not configured');
        } else {
          try {
            writeWorkerHostCredentialAlert(consoleDataOutputDir, error);
          } catch (writeError) {
            console.error(
              'failed to write worker host credential alert',
              writeError,
            );
          }
        }
      }
      throw error;
    }
    const consoleDataOutputDir = mergedInput.consoleDataOutputDir ?? null;
    if (
      consoleDataOutputDir !== null &&
      result !== null &&
      (result.launchedWorkerCount ?? 0) > 0
    ) {
      clearWorkerHostCredentialAlert(consoleDataOutputDir);
    }
    if (result) {
      if (result.rotationOrder !== null) {
        writeRotationOrderFile(result.rotationOrder);
      }
      await writeSituationFile({
        cachePath,
        projectId: result.project.id,
        issues: result.issues,
        statusNames: {
          awaitingOwnerStatus: AWAITING_OWNER_STATUS_NAME,
          preparationStatus: PREPARATION_STATUS_NAME,
          awaitingWorkspaceStatus: AWAITING_WORKSPACE_STATUS_NAME,
          failedPreparationStatus: FAILED_PREPARATION_STATUS_NAME,
        },
        config: {
          maximumPreparingIssuesCount:
            mergedInput.startPreparation?.maximumPreparingIssuesCount ?? null,
          utilizationPercentageThreshold:
            mergedInput.startPreparation?.utilizationPercentageThreshold ?? 90,
          thresholdForAutoReject: 3,
        },
        preparationProcessCheckCommand:
          mergedInput.startPreparation?.preparationProcessCheckCommand ?? null,
        localCommandRunner: nodeLocalCommandRunner,
      });

      try {
        await writeMachineStatus({
          dashboardDataDir,
          allIssuesCacheDir: `${cachePath}/allIssues-${result.project.id}`,
          disks: mergedInput.disks ?? null,
          configuredName: mergedInput.localHostName ?? null,
        });
      } catch (error) {
        console.error(
          `Failed to write machine status: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        writeTokenStatus({
          dashboardDataDir,
          tokenListJsonPath:
            mergedInput.claudeCodeOauthTokenListJsonPath ?? null,
          issues: result.issues,
          pjcode: input.projectName,
        });
      } catch (error) {
        console.error(
          `Failed to write token status: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        writeCodexSevenDayWindowStatus({
          dashboardDataDir,
          pjcode: input.projectName,
          codexHomeCandidates:
            mergedInput.startPreparation?.codexHomeCandidates ?? null,
          codexHomeEnv: process.env.CODEX_HOME,
          homeDirectory: os.homedir(),
          now: new Date(),
          repository: new FileSystemCodexRolloutRateLimitRepository(),
          logError: (message) => console.error(message),
        });
      } catch (error) {
        console.error(
          `Failed to write Codex seven day window status: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        writeCodexWorkerCountStatus({
          dashboardDataDir,
          repository: new ProcCodexRunningWorkerRepository(),
          now: new Date(),
          logError: (message) => console.error(message),
        });
      } catch (error) {
        console.error(
          `Failed to write Codex worker count status: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        await handleSubscriptionDisabledTokens({
          tokenListJsonPath:
            mergedInput.claudeCodeOauthTokenListJsonPath ?? null,
          org: input.org,
          repo: input.workingReport.repo,
          issueRepository,
        });
      } catch (error) {
        console.error(
          `Failed to handle subscription disabled tokens: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      const inTmuxNow = new Date();

      try {
        await writeInTmuxByHumanData({
          inTmuxDataOutputDir: mergedInput.inTmuxDataOutputDir ?? null,
          inTmuxConsoleBaseUrl: mergedInput.inTmuxConsoleBaseUrl ?? null,
          inTmuxConsoleToken: mergedInput.inTmuxConsoleToken ?? null,
          inTmuxProjectOrder:
            inTmuxProjectOrderOverride ??
            mergedInput.inTmuxProjectOrder ??
            null,
          pjcode: input.projectName,
          assigneeLogin: input.manager,
          org: input.org,
          repo: input.workingReport.repo,
          newIssueRepo: mergedInput.newIssueRepo ?? undefined,
          project: result.project,
          issues: result.issues,
          now: inTmuxNow,
          liveIssueStatesOf: (issueUrls) =>
            fetchInTmuxByHumanLiveIssueStates({
              ghToken: input.credentials.bot.github.token,
              issueUrls,
              projectId: result.project.id,
            }),
        });
      } catch (error) {
        console.error(
          `Failed to write in-tmux-by-human data: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        cleanClosedIssueOwnerCallFiles({
          inTmuxDataOutputDir: mergedInput.inTmuxDataOutputDir ?? null,
          pjcode: input.projectName,
          issues: result.issues,
        });
      } catch (error) {
        console.error(
          `Failed to clean owner call files of closed issues: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        await handleTokenExhaustionHandover({
          enabled: mergedInput.tokenExhaustionHandoverEnabled ?? false,
          tokenListJsonPath:
            mergedInput.claudeCodeOauthTokenListJsonPath ?? null,
          handoverMessage: mergedInput.tokenExhaustionHandoverMessage ?? null,
          bareNameLeaderHandoverMessage:
            mergedInput.tokenExhaustionHandoverBareNameLeaderMessage ?? null,
          tokenRateLimitSnapshotBaseDir:
            mergedInput.tokenRateLimitSnapshotBaseDir ?? null,
          handoverActionCooldownSeconds:
            mergedInput.tokenExhaustionHandoverActionCooldownSeconds ?? null,
          stateFilePath:
            mergedInput.tokenExhaustionHandoverStateFilePath ?? null,
          localCommandRunner: nodeLocalCommandRunner,
          now: inTmuxNow,
        });
      } catch (error) {
        console.error(
          `Failed to handle token exhaustion handover: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        await reconcileInTmuxByHumanSessions({
          project: result.project,
          inTmuxLauncherCommand: mergedInput.inTmuxLauncherCommand ?? null,
          assigneeLogin: input.manager,
          issues: result.issues,
          localCommandRunner: nodeLocalCommandRunner,
          issueStateRepository: issueRepository,
          now: inTmuxNow,
        });
      } catch (error) {
        console.error(
          `Failed to reconcile in-tmux-by-human sessions: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        await cleanStaleTmuxSessions({
          project: result.project,
          issueRepository,
          localCommandRunner: nodeLocalCommandRunner,
          now: inTmuxNow,
        });
      } catch (error) {
        console.error(
          `Failed to clean stale tmux sessions: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        const silentNotificationEnabled =
          mergedInput.silentNotificationEnabled ??
          loadSilentNotificationEnabled(fleetConfigFilePath) ??
          process.env.TDPM_SILENT_NOTIFICATION_ENABLED === 'true';
        await notifySilentTmuxSessions({
          enabled: silentNotificationEnabled,
        });
      } catch (error) {
        console.error(
          `Failed to notify silent tmux sessions: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        const outputDegenerationResetEnabled =
          mergedInput.outputDegenerationResetEnabled ??
          process.env.TDPM_OUTPUT_DEGENERATION_RESET_ENABLED === 'true';
        await resetDegeneratedTmuxSessions({
          enabled: outputDegenerationResetEnabled,
          localCommandRunner: nodeLocalCommandRunner,
          warningMessage:
            mergedInput.outputDegenerationWarningMessage ??
            process.env.TDPM_OUTPUT_DEGENERATION_WARNING_MESSAGE ??
            DEFAULT_RESET_DEGENERATED_TMUX_SESSIONS_PARAMS.warningMessage,
          graceSeconds: readSilentSeconds(
            mergedInput.outputDegenerationGraceSeconds,
            process.env.TDPM_OUTPUT_DEGENERATION_GRACE_SECONDS,
            DEFAULT_RESET_DEGENERATED_TMUX_SESSIONS_PARAMS.graceSeconds,
          ),
          cooldownSeconds: readSilentSeconds(
            mergedInput.outputDegenerationCooldownSeconds,
            process.env.TDPM_OUTPUT_DEGENERATION_COOLDOWN_SECONDS,
            DEFAULT_RESET_DEGENERATED_TMUX_SESSIONS_PARAMS.cooldownSeconds,
          ),
          cooldownStateFilePath:
            mergedInput.outputDegenerationCooldownStateFilePath ??
            process.env.TDPM_OUTPUT_DEGENERATION_COOLDOWN_STATE_FILE_PATH ??
            null,
          now: inTmuxNow,
        });
      } catch (error) {
        console.error(
          `Failed to reset degenerated tmux sessions: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return result;
  };
}
