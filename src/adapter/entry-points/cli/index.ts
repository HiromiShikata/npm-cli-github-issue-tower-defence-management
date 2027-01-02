#!/usr/bin/env node
import { createConsoleStatusChangeNotifier } from '../../repositories/HttpConsoleStatusChangeNotifier';
import {
  defaultConsoleActionsDir,
  resendConsoleQueuedWrites,
} from '../console/consolePressedOperationQueue';
import { runWithoutRateLimitWait } from '../../repositories/issue/githubRateLimitWaitPolicy';
import { Command } from 'commander';
import fs from 'fs';
import os from 'os';
import {
  isIpv4Address,
  LETS_ENCRYPT_STAGING_DIRECTORY_URL,
} from '../console/dockerLegoCertificate';

export {
  ConfigFile,
  fetchProjectReadme,
  loadConfigFile,
  mergeConfigs,
  parseProjectReadmeConfig,
  type ProjectReadmeConfig,
} from './projectConfig';

import * as path from 'path';
import { isUserOwnedProjectUrl } from '../../../domain/entities/Project';
import { workerRequestTextOf } from '../../../domain/entities/WorkerRequestText';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { CheckIssueReviewReadinessUseCase } from '../../../domain/usecases/CheckIssueReviewReadinessUseCase';
import { CliErrorReportUseCase } from '../../../domain/usecases/CliErrorReportUseCase';
import { ConsoleErrorReportUseCase } from '../../../domain/usecases/ConsoleErrorReportUseCase';
import { assignDashboardDisplayLabels } from '../../../domain/usecases/dashboard/DashboardProjectCode';
import { isOwnerCallCalledAtValid } from '../../../domain/usecases/intmux/OwnerCallFile';
import { NotifyFinishedIssuePreparationUseCase } from '../../../domain/usecases/NotifyFinishedIssuePreparationUseCase';
import { PullRequestProjectItemRemoveUseCase } from '../../../domain/usecases/PullRequestProjectItemRemoveUseCase';
import { RevertOrphanedPreparationUseCase } from '../../../domain/usecases/RevertOrphanedPreparationUseCase';
import { RevertOrphanedWaitConditionUseCase } from '../../../domain/usecases/RevertOrphanedWaitConditionUseCase';
import { StartPreparationUseCase } from '../../../domain/usecases/StartPreparationUseCase';
import {
  ingestExitCodeOf,
  ingestInboundMessages,
} from './ingestInboundMessages';
import { inboundAssigneeLoginOf } from './inboundAssigneeLogin';
import {
  inboundOutcomeRecorderOfFiles,
  persistInboundIngestRecords,
  askWrittenByPersonFnOf,
  inboundStatusWakeUseCaseOf,
  projectOf,
  readInboundOperationsConfig,
  readInboundOwnMailboxDomains,
  runInboundTriageCheck,
  runIngestSlackInboundMessages,
  runInboundInterimReplyTimer,
  runWakeInboundRecordedIssues,
  inboundGithubRepositories,
  inboundReadTokenSourceOf,
} from './inboundOperations';
import { inboundTriageTokenListJsonPathOf } from './inboundTriageTokenListJsonPath';
import { runScheduleInboundInterimReply } from './inboundInterimReply';
import {
  backfillStatusTransitionsOfIssues,
  ownersOf,
  parseBackfillSince,
  renderStatusTransitionCsvOfFile,
  searchIssueSummariesOfOwners,
} from './statusTransitionCommands';
import {
  createStatusTransitionRecorder,
  fetchGraphqlData,
  statusTransitionSyncStateFilePathOf,
} from '../../repositories/statusTransitionRecorder';
import { NodeFileStatusSyncStateRepository } from '../../repositories/NodeFileStatusSyncStateRepository';
import { serveInboundMessageIngest } from './serveInboundMessageIngest';
import { WorkerHostCredentialRejectedError } from '../../../domain/usecases/workerHostCredentialRejection';
import { WorkerSessionEndClassifyUseCase } from '../../../domain/usecases/WorkerSessionEndClassifyUseCase';
import { failureCycleBoundaryAt } from '../../../domain/usecases/countConsecutiveDispatchFailures';
import { isAuthorAuthorizedForAutoStatusCheck } from '../../../domain/usecases/isAuthorAuthorizedForAutoStatusCheck';
import { ISO_8601_UTC_DATE_TIME_CORE_PATTERN_SOURCE } from '../../../domain/services/iso8601UtcDateTimePattern';

import { FetchWebhookRepository } from '../../repositories/FetchWebhookRepository';
import { OpenAiLiveSessionRepository } from '../../repositories/OpenAiLiveSessionRepository';
import { OpenAiLiveSessionSideband } from '../../repositories/OpenAiLiveSessionSideband';
import { GitHubIssueCommentRepository } from '../../repositories/GitHubIssueCommentRepository';
import { GraphqlProjectRepository } from '../../repositories/GraphqlProjectRepository';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import { ApiV3IssueRepository } from '../../repositories/issue/ApiV3IssueRepository';
import { GraphqlProjectItemRepository } from '../../repositories/issue/GraphqlProjectItemRepository';
import { RestIssueRepository } from '../../repositories/issue/RestIssueRepository';
import {
  createFileRateLimitWriteQueue,
  createNonOverlappingRunner,
  wrapWithRateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { confirmAcceptedConsoleCreate } from '../../repositories/issue/rateLimitWriteConfirmation';
import {
  GitHubRateLimitError,
  realSleep,
} from '../../repositories/issue/githubRateLimitRetry';
import { LocalCommandIssueAttachmentRepository } from '../../repositories/LocalCommandIssueAttachmentRepository';
import { LocalCommandDispatchHostLoadRepository } from '../../repositories/LocalCommandDispatchHostLoadRepository';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import {
  projectCacheDirectory,
  tdpmCacheDirectory,
} from '../../repositories/localStorageCacheDirectory';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import { FileSystemAgentCommentWakeLogRepository } from '../../repositories/FileSystemAgentCommentWakeLogRepository';
import { startConsoleAgentCommentWake } from '../handlers/consoleAgentCommentWake';
import { consoleAgentCommentWakeProjectsBuild } from './consoleAgentCommentWakeProjects';
import { NodeLocalCommandRunner } from '../../repositories/NodeLocalCommandRunner';
import { SlackWebApiInboundSourceRepository } from '../../repositories/SlackWebApiInboundSourceRepository';
import { SlackWebApiInboundUserSourceRepository } from '../../repositories/SlackWebApiInboundUserSourceRepository';
import { GhCliInboundTaskRepository } from '../../repositories/GhCliInboundTaskRepository';
import {
  clearWorkerHostCredentialAlert,
  writeWorkerHostCredentialAlert,
} from '../handlers/workerHostCredentialAlertFile';
import { NodeTmuxSessionRepository } from '../../repositories/NodeTmuxSessionRepository';
import { AwLogIssueLatestSessionBranchRepository } from '../../repositories/AwLogIssueLatestSessionBranchRepository';
import {
  FileSystemAgentDefinitionRepository,
  resolveAgentDefinitionsDirectoryPath,
} from '../../repositories/FileSystemAgentDefinitionRepository';
import { FileSystemPreviousDispatchOauthTokenRepository } from '../../repositories/FileSystemPreviousDispatchOauthTokenRepository';
import { ProcTakeOwnershipSpawnRepository } from '../../repositories/ProcTakeOwnershipSpawnRepository';
import { secretaryScopeLibPath } from '../../repositories/secretaryScopeLibPath';
import { CliGitHubGraphqlRateLimitRepository } from '../../repositories/CliGitHubGraphqlRateLimitRepository';
import { DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP } from '../../../domain/usecases/resolveDispatchRepetition';
import { ProxyClaudeTokenUsageRepository } from '../../repositories/ProxyClaudeTokenUsageRepository';
import { SystemDateRepository } from '../../repositories/SystemDateRepository';
import { FileSystemWorkerSessionFailureStreakRepository } from '../../repositories/FileSystemWorkerSessionFailureStreakRepository';
import { FileSystemWorkerSessionLogRepository } from '../../repositories/FileSystemWorkerSessionLogRepository';
import {
  createConsoleGithubTokenResolver,
  createConsoleGithubTokenCandidatesResolver,
  extractRepositoryReference,
  withConsoleGithubTokenFallback,
  createConsoleGithubTokenResolverByProjectUrl,
  createConsoleGithubTokenResolverByRepository,
  createConsoleGithubTokenResolverByItemUrl,
  createConsoleRepositoryProjectNameResolver,
  createConsoleProjectRepositoryByUrlResolver,
  createConsoleProjectRepositoryResolver,
} from '../console/consoleGithubTokenResolver';
import {
  createLiveIssueReplayGuard,
  createQueuedWriteTargetResolver,
  isProjectArgument,
  currentExpectedStatusName,
} from '../console/consoleRateLimitWriteRouting';
import {
  CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
  CONSOLE_RATE_LIMIT_WRITE_METHODS,
} from '../console/consoleRateLimitWriteMethods';
import { projectRepositoryListsByPjcodeLoad } from '../../repositories/projectRepositoryListsLoad';
import { projectRepositoryScopeLoad } from '../../repositories/projectRepositoryScopeLoad';
import { buildReadIssueRepositoryResolver } from '../console/readOnlyTokenRotator';
import {
  fetchGithubRateLimitJson,
  readGithubRateLimitQuota,
} from '../../repositories/githubRateLimitQuota';
import { buildProjectItemRepositoryFromGraphqlProjectItemRepository } from './buildProjectItemRepositoryFromGraphqlProjectItemRepository';
import {
  createGithubAppReadTokenSource,
  mintReadOnlyTokensFromKeyPaths,
} from './githubAppTokenMinter';
import { unresumableSessionArchive } from './unresumableSessionArchive';
import { resumableSessionSelect } from './resumableSessionSelect';
import { checkIssueSilentDispatchAllowed } from './checkIssueSilentDispatchAllowed';
import { notifyFinishedIssuePreparationRunWithRetry } from './notifyFinishedIssuePreparationRetry';
import {
  checkStoryGate,
  setIssueStoryIfUnset,
  startSpecificationTask,
  StoryGateCommandOutput,
} from './storyGateCommands';
import {
  buildPjcodeToProjectUrl,
  createConsoleProjectLoader,
  createConsoleProjectResolver,
  createConsoleCacheKeyResolverByProjectUrl,
  createConsoleProjectUrlToPjcodeResolver,
  createPjcodeConfigChecker,
  createProjectIssuesCacheRepositoryResolver,
} from '../console/consoleProjectResolver';
import {
  createProjectCacheRepositoryByCacheKeyResolver,
  createRepositoryByTokenAndCacheKeyBuilder,
} from '../console/consoleProjectCacheByKey';
import {
  IssueTitleStateCache,
  PullRequestStatusCache,
} from '../console/consoleReadApi';
import { ensureConsoleRunning } from '../console/ensureConsoleRunning';
import {
  DEFAULT_WEB_PORT,
  startWebServer,
  drainWebServer,
} from '../console/webServer';
import {
  CONSOLE_STOP_DRAIN_TIMEOUT_MS,
  registerConsoleStopSignalHandlers,
} from '../console/consoleStopSignalHandlers';
import {
  createInTmuxListRefresherBindingsResolver,
  startInTmuxByHumanListRefresher,
} from '../console/inTmuxByHumanListRefresher';
import type { ConsoleWebPushOptions } from '../console/webPush/consoleWebPushOptions';
import { runServeConsoleDevCommand } from '../console/devEnvironment/serveConsoleDevEnvironment';
import {
  reportPreviousConsoleAccessTokenWarnings,
  resolvePreviousConsoleAccessToken,
  resolvePreviousConsoleAccessTokens,
} from '../console/previousConsoleAccessToken';
import {
  createConsoleAccessTokenReplacementStoreAtStartup,
  defaultConsoleAccessTokenReplacementRecordBackupFilePath,
  defaultConsoleAccessTokenReplacementRecordFilePath,
} from '../console/consoleAccessTokenReplacementRecord';
import { FileSystemConsoleTabsRepository } from '../handlers/FileSystemConsoleTabsRepository';
import { InTmuxByHumanSessionTokenCountHandler } from '../handlers/InTmuxByHumanSessionTokenCountHandler';
import { LiveSessionOauthTokenSelectHandler } from '../handlers/LiveSessionOauthTokenSelectHandler';
import {
  OauthTokenSelectHandler,
  resolveCacheDirectory,
} from '../handlers/OauthTokenSelectHandler';
import {
  previousDispatchRecordPathOf,
  markApiErrorTokenFingerprint,
  readPreviousDispatchRecord,
  recordDispatchEnd,
} from '../handlers/previousDispatchOauthToken';
import {
  ownerCallFileAppend,
  ownerCallFileDeleteInEveryProject,
  ownerCallProjectCodeInInTmuxByHumanData,
} from '../handlers/ownerCallFileStore';
import { writeRotationOrderFile } from '../handlers/rotationOrderFileWriter';
import {
  loadErrorReportingRepository,
  loadFleetTaskCreateUrl,
  loadLiveSessionOauthTokenSelectionSettings,
  loadPreparationWorkerSettings,
  loadWorkflowImprovementIssueUrl,
  resolveFleetConfigFilePath,
} from './fleetConfig';
import {
  type ConfigFile,
  fetchProjectReadme,
  loadConfigFile,
  mergeConfigs,
  parseProjectReadmeConfig,
  type ProjectReadmeConfig,
} from './projectConfig';
import { sanitizeErrorForLogging } from '../../repositories/errorSanitizer';
import { redactSecrets } from '../../../domain/services/secretRedaction';
import { installConsoleLogSanitizer } from '../console/consoleLogSanitizer';
import {
  installStandardStreamErrorGuards,
  writeStderrLineSynchronously,
} from './standardStreamErrorGuard';
import { readConsoleListsProjectSettings } from './consoleListsProjectSettings';

type StartDaemonOptions = {
  projectUrl?: string;
  manager?: string;
  defaultAgentName?: string;
  defaultLlmModelName?: string;
  defaultLlmAgentName?: string;
  maximumPreparingIssuesCount?: string;
  utilizationPercentageThreshold?: string;
  allowedIssueAuthors?: string;
  preparationProcessCheckCommand?: string;
  configFilePath: string;
  fleetConfigFilePath?: string;
};

const resolvePositiveIntegerOption = (
  rawValue: number | string | undefined,
  optionName: string,
  fallback: number,
): number => {
  if (rawValue === undefined) {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    console.error(
      `Invalid value for --${optionName}. It must be a positive integer.`,
    );
    process.exit(1);
  }
  return parsed;
};

const UTC_TIMESTAMP_PATTERN = new RegExp(
  `^${ISO_8601_UTC_DATE_TIME_CORE_PATTERN_SOURCE}(\\.\\d{1,3})?Z$`,
);

const resolveUtcTimestampOption = (
  rawValue: string | undefined,
  optionName: string,
): Date | null => {
  if (rawValue === undefined) {
    return null;
  }
  const parsed = new Date(rawValue);
  if (
    !UTC_TIMESTAMP_PATTERN.test(rawValue) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 19) !== rawValue.slice(0, 19)
  ) {
    console.error(
      `Invalid value for --${optionName}: "${rawValue}". It must be an ISO-8601 UTC timestamp such as 2026-01-31T09:00:00Z.`,
    );
    process.exit(1);
  }
  return parsed;
};

type NotifyFinishedOptions = {
  issueUrl: string;
  projectUrl?: string;
  thresholdForAutoReject?: string;
  thresholdForDispatchLoop?: string;
  workflowBlockerResolvedWebhookUrl?: string;
  configFilePath: string;
  fleetConfigFilePath?: string;
  missingAgentName?: string;
  sessionErrorLine?: string;
  deferPreparation?: boolean;
  rateLimitRejected?: boolean;
  promptTooLongOnResume?: boolean;
  moveToFailedPreparation?: boolean;
  dispatchStartedAt?: string;
  noWorkerAdmitted?: boolean;
  sessionLogFilePath?: string;
  sessionWasResumed?: boolean;
};

type NotifyFinishedSessionEndFlags = {
  sessionErrorLine: string | null;
  rateLimitRejected: boolean | null;
  promptTooLongOnResume: boolean | null;
  moveToFailedPreparation: boolean | null;
  turnNotCompleted: boolean | null;
  sessionTerminatedBySignal: boolean | null;
  apiErrorEnded: boolean | null;
};

const notifyFinishedSessionEndFlagsResolve = async (
  options: NotifyFinishedOptions,
  boundary: {
    token: string;
    isTrustedAuthor: (author: string) => boolean;
  },
): Promise<NotifyFinishedSessionEndFlags> => {
  const explicitSessionEndFlags: NotifyFinishedSessionEndFlags = {
    sessionErrorLine: options.sessionErrorLine ?? null,
    rateLimitRejected: options.rateLimitRejected ?? null,
    promptTooLongOnResume: options.promptTooLongOnResume ?? null,
    moveToFailedPreparation: options.moveToFailedPreparation ?? null,
    turnNotCompleted: null,
    sessionTerminatedBySignal: null,
    apiErrorEnded: null,
  };
  if (options.sessionLogFilePath === undefined) {
    return explicitSessionEndFlags;
  }
  const failureStreakBoundaryAt = failureCycleBoundaryAt({
    comments: await new GitHubIssueCommentRepository(
      boundary.token,
    ).getCommentsFromIssue({ url: options.issueUrl }),
    isTrustedAuthor: boundary.isTrustedAuthor,
  });
  const workerSessionEndClassification =
    await new WorkerSessionEndClassifyUseCase(
      new FileSystemWorkerSessionLogRepository(),
      new FileSystemWorkerSessionFailureStreakRepository(),
    ).run({
      issueUrl: options.issueUrl,
      sessionLogFilePath: options.sessionLogFilePath,
      sessionWasResumed: options.sessionWasResumed === true,
      missingAgentNameReported:
        options.missingAgentName !== undefined &&
        options.missingAgentName !== '',
      failureStreakBoundaryAt,
    });
  for (const diagnosticLine of workerSessionEndClassification.diagnosticLines) {
    console.log(diagnosticLine);
  }
  return {
    sessionErrorLine:
      workerSessionEndClassification.sessionErrorLine ??
      explicitSessionEndFlags.sessionErrorLine,
    rateLimitRejected: workerSessionEndClassification.rateLimitRejected
      ? true
      : explicitSessionEndFlags.rateLimitRejected,
    promptTooLongOnResume: workerSessionEndClassification.promptTooLongOnResume
      ? true
      : explicitSessionEndFlags.promptTooLongOnResume,
    moveToFailedPreparation:
      workerSessionEndClassification.moveToFailedPreparation
        ? true
        : explicitSessionEndFlags.moveToFailedPreparation,
    turnNotCompleted: workerSessionEndClassification.turnNotCompleted
      ? true
      : explicitSessionEndFlags.turnNotCompleted,
    sessionTerminatedBySignal:
      workerSessionEndClassification.terminatedBySignal,
    apiErrorEnded: workerSessionEndClassification.apiErrorEnded,
  };
};

type CheckIssueReviewReadinessOptions = {
  issueUrl: string;
  projectUrl?: string;
  configFilePath: string;
};

type ServeWebOptions = {
  configFilePath: string;
  port?: string;
  httpsPort?: string;
  acmeIpAddress?: string;
  acmeDataDirectory?: string;
  acmeServerUrl?: string;
  consoleDataOutputDir?: string;
  inTmuxDataDir?: string;
  dashboardDir?: string;
  dashboardDataDir?: string;
  dashboardProjectNames?: string;
  fleetConfigFilePath?: string;
  enableConsoleV2IssueOperations?: boolean;
};

const consoleWebPushOptionsFromConfig = (
  config: ConfigFile,
): ConsoleWebPushOptions | undefined => {
  if (config.consoleWebPushEnabled !== true) return undefined;
  const {
    consoleWebPushVapidPublicKey: vapidPublicKey,
    consoleWebPushVapidPrivateKey: vapidPrivateKey,
    consoleWebPushVapidSubject: vapidSubject,
  } = config;
  const missingKeys: string[] = [];
  const requireConfigString = (key: string, value: unknown): string => {
    if (typeof value !== 'string' || value.length === 0) {
      missingKeys.push(key);
      return '';
    }
    return value;
  };
  const validVapidPublicKey = requireConfigString(
    'consoleWebPushVapidPublicKey',
    vapidPublicKey,
  );
  const validVapidPrivateKey = requireConfigString(
    'consoleWebPushVapidPrivateKey',
    vapidPrivateKey,
  );
  const validVapidSubject = requireConfigString(
    'consoleWebPushVapidSubject',
    vapidSubject,
  );
  if (missingKeys.length > 0) {
    console.error(
      `${missingKeys.join(', ')} is required when consoleWebPushEnabled is true`,
    );
    process.exit(1);
    return undefined;
  }
  return {
    vapidPublicKey: validVapidPublicKey,
    vapidPrivateKey: validVapidPrivateKey,
    vapidSubject: validVapidSubject,
  };
};

type OwnerCallFileAppendOptions = {
  session: string;
  calledAt: string;
  bodyFile: string;
  inTmuxDataDir?: string;
};

type OwnerCallFileDeleteOptions = {
  session: string;
  inTmuxDataDir?: string;
};

const DEFAULT_IN_TMUX_DATA_DIR =
  '/home/hiromi/0_workspaces/workspace1/jsonpub/in-tmux-by-human';

const DEFAULT_DASHBOARD_DIR = '/home/hiromi/0_workspaces/workspace1/jsonpub';

const DEFAULT_DASHBOARD_DATA_DIR: string | null = null;

export const parseDashboardProjectNames = (
  raw: string | undefined,
): string[] => {
  const names = (raw ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  if (names.length === 0) {
    console.error(
      '--dashboardProjectNames must list at least one project name',
    );
    return process.exit(1);
  }
  try {
    assignDashboardDisplayLabels(names);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return process.exit(1);
  }
  return names;
};

type SelectOauthTokenOptions = {
  tokenListJsonPath?: string;
  cacheDir?: string;
};

type SelectLlmLaunchFlagsOptions = {
  configFilePath: string;
};

type SelectLiveSessionOauthTokenOptions = {
  tokenListJsonPath?: string;
  cacheDir?: string;
  fleetConfigFilePath?: string;
  sessionName?: string;
};

type RecordLiveSessionOauthTokenDispatchEndOptions = {
  sessionName: string;
  cacheDir?: string;
};

type CountInTmuxByHumanSessionsPerTokenOptions = {
  configFilePath: string;
  projectUrl?: string;
  tokenListJsonPath?: string;
};

type KillTmuxSessionOptions = {
  session?: string;
  self?: boolean;
};

type AttachOrCreateOptions = {
  issueUrl: string;
};

type ArchiveUnresumableSessionOptions = {
  logFile: string;
  sessionDir: string;
  archiveDir: string;
};

type SelectResumableSessionOptions = {
  sessionName: string;
  sessionDir: string;
  archiveRoot: string;
  otherSessionDir: string[];
};

type CheckIssueSilentDispatchAllowedOptions = {
  issueUrl: string;
};

type WorkerRequestTextReadOptions = {
  issueUrl: string;
};

type CheckStoryGateOptions = {
  issueUrl: string;
  agentName: string;
  triageAgentName: string;
  specificationAgentName: string;
  configDirectory: string;
  outputDirectory: string;
  configFilePath?: string;
  dryRun?: boolean;
};

type SetIssueStoryIfUnsetOptions = {
  issueUrl: string;
  story: string;
  configFilePath?: string;
  dryRun?: boolean;
};

type StartSpecificationTaskOptions = {
  issueUrl: string;
  specificationAgentName: string;
  configFilePath?: string;
  dryRun?: boolean;
};

type RemovePullRequestProjectItemsOptions = {
  projectId: string;
  backupFilePath: string;
};

const buildGithubRepositoryParams = (
  localStorageRepository: LocalStorageRepository,
  token: string,
): readonly [LocalStorageRepository, string] => [localStorageRepository, token];

const parseInTmuxProjectOrder = (raw: string | undefined): string[] | null => {
  if (raw === undefined) {
    return null;
  }
  return raw
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
};

interface ScheduleOptions {
  trigger: 'issue' | 'schedule';
  config: string;
  issue?: string;
  verbose: boolean;
  inTmuxProjectOrder?: string;
}

type IngestInboundMessagesCliOptions = {
  configFilePath: string;
  projectCode: string;
  messagesFilePath: string;
  tokenConfigFilePath?: string;
};

type InboundOperationCliOptions = {
  configFilePath: string;
  projectCode: string;
  dryRun: boolean;
  tokenConfigFilePath?: string;
};

export const program = new Command();

program
  .name('github-issue-tower-defence-management')
  .description('CLI tool for GitHub Issue Tower Defence Management');

program
  .command('schedule', { isDefault: true })
  .description('Handle scheduled events (trigger: schedule)')
  .requiredOption(
    '-t, --trigger <type>',
    'Trigger type: schedule (issue is accepted but not implemented and exits with code 1)',
    /^(issue|schedule)$/i,
  )
  .requiredOption('-c, --config <path>', 'Path to config YAML file')
  .option('-v, --verbose', 'Verbose output')
  .option('-i, --issue <url>', 'GitHub Issue URL')
  .option(
    '--inTmuxProjectOrder <names>',
    'Comma-separated project names, in display order, for the in-tmux-by-human session list. When omitted, falls back to the inTmuxProjectOrder value in the config file.',
  )
  .action(async (options: ScheduleOptions) => {
    const trigger = options.trigger.toLowerCase();
    if (trigger === 'issue' && !options.issue) {
      console.error('Issue URL is required when trigger type is "issue"');
      process.exit(1);
    }
    if (trigger === 'issue') {
      console.error(
        'Trigger type "issue" is not implemented. Use "-t schedule" instead.',
      );
      process.exit(1);
    }
    if (trigger === 'schedule') {
      const scheduleFleetConfigFilePath = resolveFleetConfigFilePath(null);
      let scheduleErrorReportingRepository: string | null;
      try {
        scheduleErrorReportingRepository = loadErrorReportingRepository(
          scheduleFleetConfigFilePath,
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        return process.exit(1);
      }
      process.env.TDPM_ERROR_REPORT_REPOSITORY =
        scheduleErrorReportingRepository ??
        loadConfigFile(options.config).errorReportingRepository ??
        process.env.TDPM_ERROR_REPORT_REPOSITORY ??
        '';
      const {
        HandleScheduledEventUseCaseHandler,
        ScheduledEventHandlerInputValidationError,
      } = await import('../handlers/HandleScheduledEventUseCaseHandler');
      const handler = new HandleScheduledEventUseCaseHandler(
        projectRepositoryScopeLoad,
      );
      try {
        await handler.handle(
          options.config,
          options.verbose,
          parseInTmuxProjectOrder(options.inTmuxProjectOrder),
        );
      } catch (error) {
        if (error instanceof ScheduledEventHandlerInputValidationError) {
          console.error(redactSecrets(error.message));
          return process.exit(1);
        }
        throw error;
      }
    }
  });

program
  .command('startDaemon')
  .description('Start daemon to prepare GitHub issues')
  .requiredOption(
    '--configFilePath <path>',
    'Path to config file for tower defence management',
  )
  .option('--projectUrl <url>', 'GitHub project URL')
  .option(
    '--manager <login>',
    'GitHub login of the manager; only Awaiting Workspace issues assigned to this login are picked up',
  )
  .option('--defaultAgentName <name>', 'Default agent name')
  .option('--defaultLlmModelName <name>', 'Default LLM model name')
  .option('--defaultLlmAgentName <name>', 'Default LLM agent name')
  .option(
    '--maximumPreparingIssuesCount <count>',
    'Maximum number of issues in preparation status (default: 6)',
  )
  .option(
    '--utilizationPercentageThreshold <percent>',
    'Accepted for compatibility only; no longer affects Claude token selection (tokens are not excluded by their 5h utilization). It is still reported in the situation file (default: 90)',
  )
  .option(
    '--allowedIssueAuthors <authors>',
    'Comma-separated list of allowed issue authors',
  )
  .option(
    '--preparationProcessCheckCommand <template>',
    'Shell command template with {URL} placeholder to check if a preparation process is alive',
  )
  .option(
    '--fleetConfigFilePath <path>',
    'Path to the fleet-wide YAML config file holding the preparationWorker mapping (normalConcurrentLimit, maxConcurrentWorkers, graphqlRateLimitFloor); falls back to the TDPM_FLEET_CONFIG environment variable, and to the built-in values when neither is set',
  )
  .action(async (options: StartDaemonOptions) => {
    const token = process.env.GH_TOKEN;
    if (!token) {
      console.error('GH_TOKEN environment variable is required');
      process.exit(1);
    }

    const configFileValues = loadConfigFile(options.configFilePath);

    const cliOverrides: ConfigFile = {
      projectUrl: options.projectUrl,
      manager: options.manager,
      defaultAgentName: options.defaultAgentName,
      defaultLlmModelName: options.defaultLlmModelName,
      defaultLlmAgentName: options.defaultLlmAgentName,
      maximumPreparingIssuesCount: options.maximumPreparingIssuesCount
        ? Number(options.maximumPreparingIssuesCount)
        : undefined,
      utilizationPercentageThreshold: options.utilizationPercentageThreshold
        ? Number(options.utilizationPercentageThreshold)
        : undefined,
      allowedIssueAuthors: options.allowedIssueAuthors,
      preparationProcessCheckCommand: options.preparationProcessCheckCommand,
    };

    const tempProjectUrl =
      cliOverrides.projectUrl ?? configFileValues.projectUrl;

    let readmeOverrides: ProjectReadmeConfig = {};
    if (tempProjectUrl) {
      const readme = await fetchProjectReadme(tempProjectUrl, token);
      if (readme) {
        readmeOverrides = parseProjectReadmeConfig(readme, tempProjectUrl);
      }
    }

    const config = mergeConfigs(
      configFileValues,
      cliOverrides,
      readmeOverrides,
    );

    const fleetConfigFilePath = resolveFleetConfigFilePath(
      options.fleetConfigFilePath ?? null,
    );
    let daemonErrorReportingRepository: string | null;
    try {
      daemonErrorReportingRepository =
        loadErrorReportingRepository(fleetConfigFilePath);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return process.exit(1);
    }
    process.env.TDPM_ERROR_REPORT_REPOSITORY =
      daemonErrorReportingRepository ??
      config.errorReportingRepository ??
      process.env.TDPM_ERROR_REPORT_REPOSITORY ??
      '';

    const projectUrl = config.projectUrl;
    const defaultAgentName = config.defaultAgentName;
    const manager = config.manager;

    if (!projectUrl) {
      console.error(
        'projectUrl is required. Provide via --projectUrl, config file, or project README.',
      );
      process.exit(1);
    }
    if (!defaultAgentName) {
      console.error(
        'defaultAgentName is required. Provide via --defaultAgentName or config file.',
      );
      process.exit(1);
    }
    if (!manager) {
      console.error(
        'manager is required. Provide via the config file so that only issues assigned to the manager are picked up.',
      );
      process.exit(1);
    }

    let maximumPreparingIssuesCount: number | null = null;
    const rawMaxCount = config.maximumPreparingIssuesCount;
    if (rawMaxCount !== undefined) {
      const parsedCount = Number(rawMaxCount);
      if (
        !Number.isFinite(parsedCount) ||
        !Number.isInteger(parsedCount) ||
        parsedCount <= 0
      ) {
        console.error(
          'Invalid value for --maximumPreparingIssuesCount. It must be a positive integer.',
        );
        process.exit(1);
      }
      maximumPreparingIssuesCount = parsedCount;
    }

    console.log(
      `maximumPreparingIssuesCount: ${maximumPreparingIssuesCount ?? 'null (default: 6)'}`,
    );

    let preparationWorkerSettings: ReturnType<
      typeof loadPreparationWorkerSettings
    >;
    try {
      preparationWorkerSettings =
        loadPreparationWorkerSettings(fleetConfigFilePath);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return process.exit(1);
    }
    const fleetConfigSource =
      fleetConfigFilePath !== null
        ? ' (source: fleetConfig)'
        : ' (source: built-in default)';
    console.log(
      `Effective normalConcurrentLimit: ${preparationWorkerSettings.normalConcurrentLimit}${fleetConfigSource}`,
    );
    console.log(
      `Effective maxConcurrentWorkers: ${preparationWorkerSettings.maxConcurrentWorkers}${fleetConfigSource}`,
    );
    console.log(
      `Effective graphqlRateLimitFloor: ${preparationWorkerSettings.graphqlRateLimitFloor}${fleetConfigSource}`,
    );

    const projectName = config.projectName ?? 'default';
    const localStorageRepository = new LocalStorageRepository();
    const cachePath = projectCacheDirectory(projectName);
    const localStorageCacheRepository = new LocalStorageCacheRepository(
      localStorageRepository,
      cachePath,
    );
    const githubRepositoryParams = buildGithubRepositoryParams(
      localStorageRepository,
      token,
    );
    const readTokenSource = createGithubAppReadTokenSource(
      config.githubAppPrivateKeyPaths ?? [],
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
      new SystemDateRepository(),
      ...githubRepositoryParams,
      realSleep,
      readTokenSource,
      createConsoleStatusChangeNotifier(config),
    );
    const localCommandRunner = new NodeLocalCommandRunner();

    const preparationProcessCheckCommand =
      config.preparationProcessCheckCommand;
    if (preparationProcessCheckCommand) {
      const revertIssueCommentRepository = new GitHubIssueCommentRepository(
        token,
        localStorageCacheRepository,
      );
      const revertConsoleDataOutputDir = config.consoleDataOutputDir ?? null;
      const revertUseCase = new RevertOrphanedPreparationUseCase(
        projectRepository,
        issueRepository,
        revertIssueCommentRepository,
        localCommandRunner,
        undefined,
        revertConsoleDataOutputDir !== null
          ? new FileSystemConsoleTabsRepository(
              revertConsoleDataOutputDir,
              projectName,
            )
          : null,
      );
      await revertUseCase.run({
        projectUrl,
        preparationProcessCheckCommand,
        thresholdForAutoReject: config.thresholdForAutoReject ?? 3,
        thresholdForDispatchLoop: config.thresholdForDispatchLoop,
        awLogDirectoryPath: config.awLogDirectoryPath,
        awLogStaleThresholdMinutes: config.awLogStaleThresholdMinutes,
        labelsAsLlmAgentName: config.labelsAsLlmAgentName ?? null,
        labelsNotRequiringPullRequest:
          config.labelsNotRequiringPullRequest ?? null,
      });

      const revertOrphanedWaitConditionUseCase =
        new RevertOrphanedWaitConditionUseCase(
          projectRepository,
          issueRepository,
          revertIssueCommentRepository,
          localCommandRunner,
        );
      await revertOrphanedWaitConditionUseCase.run({
        projectUrl,
        preparationProcessCheckCommand,
        awLogDirectoryPath: config.awLogDirectoryPath,
        awLogStaleThresholdMinutes: config.awLogStaleThresholdMinutes,
      });
    }

    const claudeTokenUsageRepository = new ProxyClaudeTokenUsageRepository(
      config.claudeCodeOauthTokenListJsonPath ?? null,
    );
    const useCase = new StartPreparationUseCase(
      projectRepository,
      issueRepository,
      localCommandRunner,
      claudeTokenUsageRepository,
      new ProcTakeOwnershipSpawnRepository(),
      new CliGitHubGraphqlRateLimitRepository(localCommandRunner),
      new AwLogIssueLatestSessionBranchRepository(
        config.awLogDirectoryPath ?? null,
      ),
      undefined,
      new FileSystemAgentDefinitionRepository(
        resolveAgentDefinitionsDirectoryPath(
          config.agentDefinitionsDirectoryPath,
        ),
      ),
      new FileSystemPreviousDispatchOauthTokenRepository(
        previousDispatchRecordPathOf(resolveCacheDirectory(null)),
      ),
      os.hostname(),
      new LocalCommandDispatchHostLoadRepository(localCommandRunner),
    );

    const rawAllowedIssueAuthors = config.allowedIssueAuthors;
    const allowedIssueAuthors = rawAllowedIssueAuthors
      ? rawAllowedIssueAuthors
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : null;

    const codexHomeCandidates =
      config.codexHomeCandidates && config.codexHomeCandidates.length > 0
        ? config.codexHomeCandidates
        : null;

    if (config.consoleAccessToken) {
      const consoleProcess = await ensureConsoleRunning(
        options.configFilePath,
        DEFAULT_WEB_PORT,
        Object.keys(config.consoleProjects ?? {}),
      );
      if (consoleProcess !== null) {
        process.once('SIGTERM', () => {
          consoleProcess.kill();
          process.exit(0);
        });
        process.once('SIGINT', () => {
          consoleProcess.kill();
          process.exit(0);
        });
      }
    }

    const consoleDataOutputDir = config.consoleDataOutputDir ?? null;
    let preparationResult;
    try {
      preparationResult = await useCase.run({
        projectUrl,
        defaultAgentName,
        defaultLlmModelName: config.defaultLlmModelName ?? null,
        defaultLlmAgentName: config.defaultLlmAgentName ?? null,
        configFilePath: options.configFilePath,
        maximumPreparingIssuesCount,
        allowedIssueAuthors,
        defaultTaskNameWithOwner: readConsoleListsProjectSettings(
          options.configFilePath,
        ).defaultTaskNameWithOwner,
        manager,
        codexHomeCandidates,
        labelsAsLlmAgentName: config.labelsAsLlmAgentName ?? null,
        agents: config.agents ?? null,
        normalConcurrentLimit: preparationWorkerSettings.normalConcurrentLimit,
        maxConcurrentWorkers: preparationWorkerSettings.maxConcurrentWorkers,
        graphqlRateLimitFloor: preparationWorkerSettings.graphqlRateLimitFloor,
      });
    } catch (error) {
      if (error instanceof WorkerHostCredentialRejectedError) {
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
    if (
      consoleDataOutputDir !== null &&
      (preparationResult.launchedWorkerCount ?? 0) > 0
    ) {
      clearWorkerHostCredentialAlert(consoleDataOutputDir);
    }
    if (preparationResult.rotationOrder !== null) {
      writeRotationOrderFile(preparationResult.rotationOrder);
    }
  });

program
  .command('notifyFinishedIssuePreparation')
  .description('Notify that issue preparation is finished')
  .requiredOption(
    '--configFilePath <path>',
    'Path to config file for tower defence management',
  )
  .requiredOption('--issueUrl <url>', 'GitHub issue URL')
  .option('--projectUrl <url>', 'GitHub project URL')
  .option(
    '--thresholdForAutoReject <count>',
    'Threshold for auto-escalation after consecutive rejections (default: 3)',
  )
  .option(
    '--thresholdForDispatchLoop <count>',
    'Threshold for auto-escalation after one agent is dispatched this many times since the last human comment (default: 6)',
  )
  .option(
    '--workflowBlockerResolvedWebhookUrl <url>',
    'Webhook URL to notify when a workflow blocker issue status changes to awaiting owner. Supports {URL} and {MESSAGE} placeholders.',
  )
  .option(
    '--missingAgentName <name>',
    'Agent definition name that was not found, triggering the missing-agent task creation path',
  )
  .option(
    '--sessionErrorLine <line>',
    'Exact error line from the session log to include in the task issue body',
  )
  .option(
    '--deferPreparation',
    'Defer the item via the Reactivation Trigger fields (sets nextActionDate to tomorrow) without creating any issue; use for transient upstream failures',
  )
  .option(
    '--rateLimitRejected',
    'Return the item to Awaiting Workspace without incrementing the consecutive-no-report counter; use when the session ended due to an API rate limit rejection',
  )
  .option(
    '--promptTooLongOnResume',
    'Return the item to Awaiting Workspace without incrementing the consecutive-no-report counter; use when a resumed session failed immediately because its carried-over conversation exceeded the model prompt length limit',
  )
  .option(
    '--moveToFailedPreparation',
    'Move the item to Failed Preparation status after reaching the consecutive failure threshold',
  )
  .option(
    '--fleetConfigFilePath <path>',
    'Path to fleet config YAML file (also read from TDPM_FLEET_CONFIG env var)',
  )
  .option(
    '--dispatchStartedAt <timestamp>',
    "ISO-8601 UTC timestamp (for example 2026-01-31T09:00:00Z) at which the item entered Preparation for the session that just ended; an agent report posted before it is not counted as that session's report, so a session that posts nothing is counted toward the consecutive-no-report threshold",
  )
  .option(
    '--noWorkerAdmitted',
    'The dispatch admitted no worker, so an owner-confirmation request from an earlier dispatch must not route the issue to Awaiting Owner',
  )
  .option(
    '--sessionLogFilePath <path>',
    'Path to the log of the worker session that just ended; it is classified once before the notification, and a usage-limit or rejected rate-limit ending, a prompt too long on resume, or a third consecutive ending with the same non-completed terminal_reason sets --rateLimitRejected, --promptTooLongOnResume, or --moveToFailedPreparation with its own session error line',
  )
  .option(
    '--sessionWasResumed',
    'The worker session that just ended resumed a previous conversation; with --sessionLogFilePath, a blocking_limit ending before any tool call then sets --promptTooLongOnResume',
  )
  .action(async (options: NotifyFinishedOptions) => {
    const token = process.env.GH_TOKEN;
    if (!token) {
      console.error('GH_TOKEN environment variable is required');
      process.exit(1);
    }

    const configFileValues = loadConfigFile(options.configFilePath);

    const cliOverrides: ConfigFile = {
      projectUrl: options.projectUrl,
      thresholdForAutoReject: options.thresholdForAutoReject
        ? Number(options.thresholdForAutoReject)
        : undefined,
      thresholdForDispatchLoop: options.thresholdForDispatchLoop
        ? Number(options.thresholdForDispatchLoop)
        : undefined,
      workflowBlockerResolvedWebhookUrl:
        options.workflowBlockerResolvedWebhookUrl,
    };

    const tempProjectUrl =
      cliOverrides.projectUrl ?? configFileValues.projectUrl;

    let readmeOverrides: ProjectReadmeConfig = {};
    if (tempProjectUrl) {
      const readme = await fetchProjectReadme(tempProjectUrl, token);
      if (readme) {
        readmeOverrides = parseProjectReadmeConfig(readme, tempProjectUrl);
      }
    }

    const config = mergeConfigs(
      configFileValues,
      cliOverrides,
      readmeOverrides,
    );

    const notifyAllowedIssueAuthors = config.allowedIssueAuthors
      ? config.allowedIssueAuthors
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : null;
    const sessionEndFlags = await notifyFinishedSessionEndFlagsResolve(
      options,
      {
        token,
        isTrustedAuthor: (author: string) =>
          isAuthorAuthorizedForAutoStatusCheck(
            author,
            notifyAllowedIssueAuthors,
          ),
      },
    );

    const notifyFleetConfigFilePath = resolveFleetConfigFilePath(
      options.fleetConfigFilePath ?? null,
    );
    let notifyLoadedErrorReportingRepository: string | null;
    try {
      notifyLoadedErrorReportingRepository = loadErrorReportingRepository(
        notifyFleetConfigFilePath,
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return process.exit(1);
    }
    const notifyEffectiveErrorReportingRepo =
      notifyLoadedErrorReportingRepository ??
      config.errorReportingRepository ??
      null;
    process.env.TDPM_ERROR_REPORT_REPOSITORY =
      notifyEffectiveErrorReportingRepo ??
      process.env.TDPM_ERROR_REPORT_REPOSITORY ??
      '';
    const projectUrl = config.projectUrl;

    if (!projectUrl) {
      console.error(
        'projectUrl is required. Provide via --projectUrl, config file, or project README.',
      );
      process.exit(1);
    }

    const thresholdForAutoReject = resolvePositiveIntegerOption(
      config.thresholdForAutoReject,
      'thresholdForAutoReject',
      3,
    );
    const thresholdForDispatchLoop = resolvePositiveIntegerOption(
      config.thresholdForDispatchLoop,
      'thresholdForDispatchLoop',
      DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP,
    );
    const dispatchStartedAt = resolveUtcTimestampOption(
      options.dispatchStartedAt,
      'dispatchStartedAt',
    );

    const workflowBlockerResolvedWebhookUrl: string | null =
      config.workflowBlockerResolvedWebhookUrl ?? null;

    const projectName = config.projectName ?? 'default';

    const rawAllowedIssueAuthors = config.allowedIssueAuthors;
    const allowedIssueAuthors = rawAllowedIssueAuthors
      ? rawAllowedIssueAuthors
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : null;

    await notifyFinishedIssuePreparationRunWithRetry(
      async () => {
        const localStorageRepository = new LocalStorageRepository();
        const cachePath = projectCacheDirectory(projectName);
        const localStorageCacheRepository = new LocalStorageCacheRepository(
          localStorageRepository,
          cachePath,
        );
        const githubRepositoryParams = buildGithubRepositoryParams(
          localStorageRepository,
          token,
        );
        const readTokenSource = createGithubAppReadTokenSource(
          config.githubAppPrivateKeyPaths ?? [],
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
          new SystemDateRepository(),
          ...githubRepositoryParams,
          realSleep,
          readTokenSource,
          createConsoleStatusChangeNotifier(config),
        );
        const issueCommentRepository = new GitHubIssueCommentRepository(
          token,
          localStorageCacheRepository,
        );
        const webhookRepository = new FetchWebhookRepository();

        const consoleDataOutputDir = config.consoleDataOutputDir ?? null;
        const consoleTabsRepository =
          consoleDataOutputDir !== null
            ? new FileSystemConsoleTabsRepository(
                consoleDataOutputDir,
                projectName,
              )
            : null;

        const useCase = new NotifyFinishedIssuePreparationUseCase(
          projectRepository,
          issueRepository,
          issueCommentRepository,
          webhookRepository,
          consoleTabsRepository,
        );

        try {
          await useCase.run({
            projectUrl,
            issueUrl: options.issueUrl,
            thresholdForAutoReject,
            thresholdForDispatchLoop,
            workflowBlockerResolvedWebhookUrl,
            allowedIssueAuthors,
            labelsAsLlmAgentName: config.labelsAsLlmAgentName ?? null,
            labelsNotRequiringPullRequest:
              config.labelsNotRequiringPullRequest ?? null,
            changeTargetPathAliases: config.changeTargetPathAliases ?? null,
            agents: config.agents ?? null,
            missingAgentName: options.missingAgentName ?? null,
            sessionErrorLine: sessionEndFlags.sessionErrorLine,
            manager: config.manager ?? null,
            developerAgentNames: config.developerAgentNames ?? null,
            defaultAgentName: config.defaultAgentName ?? null,
            deferPreparation: options.deferPreparation ?? null,
            rateLimitRejected: sessionEndFlags.rateLimitRejected,
            promptTooLongOnResume: sessionEndFlags.promptTooLongOnResume,
            moveToFailedPreparation: sessionEndFlags.moveToFailedPreparation,
            sessionEndedWithoutCompletingTurn: sessionEndFlags.turnNotCompleted,
            sessionTerminatedBySignal:
              sessionEndFlags.sessionTerminatedBySignal,
            apiErrorEnded: sessionEndFlags.apiErrorEnded,
            readDispatchTokenFingerprint: (sessionName: string) =>
              readPreviousDispatchRecord(
                previousDispatchRecordPathOf(resolveCacheDirectory(null)),
                sessionName,
              ).tokenFingerprint,
            markDispatchApiErrorToken: (sessionName: string) => {
              const markDiagnostic = markApiErrorTokenFingerprint(
                previousDispatchRecordPathOf(resolveCacheDirectory(null)),
                sessionName,
                Math.floor(Date.now() / 1000),
              );
              if (markDiagnostic !== null) {
                console.warn(markDiagnostic);
              }
            },
            tdpmReportingRepository: notifyEffectiveErrorReportingRepo,
            projectName: config.projectName ?? null,
            dispatchStartedAt,
            noWorkerAdmitted: options.noWorkerAdmitted === true,
          });
        } catch (e) {
          if (e instanceof GitHubRateLimitError) {
            console.warn(
              `notifyFinishedIssuePreparation rate-limited, will retry next cycle: ${e.message}`,
            );
            return;
          }
          throw e;
        }
      },
      {
        sleep: realSleep,
        writeLine: (line) => console.log(line),
        writeAttemptFailure: (error) =>
          console.error(sanitizeErrorForLogging(error)),
      },
    );
  });

program
  .command('selectLlmLaunchFlags')
  .description(
    'Print the --effort and --autocompact launch flags for a worker session, derived from the defaultLlmEffortLevel and defaultLlmAutocompactMode fields of the config file at --configFilePath. Writes "--effort <value>" using defaultLlmEffortLevel, falling back to "xhigh" when defaultLlmEffortLevel is unset or empty. Writes "--autocompact <value>" after it on the same stdout line only when defaultLlmAutocompactMode is set to a non-empty value. The launcher decides no value itself and only forwards these flags to claude-agent, the same split as the selectLiveSessionOauthToken command.',
  )
  .requiredOption(
    '--configFilePath <path>',
    'Path to config file for tower defence management',
  )
  .action((options: SelectLlmLaunchFlagsOptions) => {
    const config = loadConfigFile(options.configFilePath);
    const effortFlag = ['--effort', config.defaultLlmEffortLevel || 'xhigh'];
    const autocompactFlag = config.defaultLlmAutocompactMode
      ? ['--autocompact', config.defaultLlmAutocompactMode]
      : [];
    process.stdout.write(`${[...effortFlag, ...autocompactFlag].join(' ')}\n`);
  });

program
  .command('checkIssueReviewReadiness')
  .description(
    'Check whether an issue is in a review-ready state without mutating any field or posting any comment',
  )
  .requiredOption(
    '--configFilePath <path>',
    'Path to config file for tower defence management',
  )
  .requiredOption('--issueUrl <url>', 'GitHub issue URL')
  .option('--projectUrl <url>', 'GitHub project URL (optional)')
  .action(async (options: CheckIssueReviewReadinessOptions) => {
    const token = process.env.GH_TOKEN;
    if (!token) {
      console.error('GH_TOKEN environment variable is required');
      process.exit(1);
    }

    const configFileValues = loadConfigFile(options.configFilePath);

    const cliOverrides: ConfigFile = {
      projectUrl: options.projectUrl,
    };

    const tempProjectUrl =
      cliOverrides.projectUrl ?? configFileValues.projectUrl;

    let readmeOverrides: ProjectReadmeConfig = {};
    if (tempProjectUrl) {
      const readme = await fetchProjectReadme(tempProjectUrl, token);
      if (readme) {
        readmeOverrides = parseProjectReadmeConfig(readme, tempProjectUrl);
      }
    }

    const config = mergeConfigs(
      configFileValues,
      cliOverrides,
      readmeOverrides,
    );

    const checkIssueReviewFleetConfigFilePath =
      resolveFleetConfigFilePath(null);
    let checkIssueReviewErrorReportingRepository: string | null;
    try {
      checkIssueReviewErrorReportingRepository = loadErrorReportingRepository(
        checkIssueReviewFleetConfigFilePath,
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return process.exit(1);
    }
    process.env.TDPM_ERROR_REPORT_REPOSITORY =
      checkIssueReviewErrorReportingRepository ??
      config.errorReportingRepository ??
      process.env.TDPM_ERROR_REPORT_REPOSITORY ??
      '';

    const projectName = config.projectName ?? 'default';
    const localStorageRepository = new LocalStorageRepository();
    const cachePath = projectCacheDirectory(projectName);
    const localStorageCacheRepository = new LocalStorageCacheRepository(
      localStorageRepository,
      cachePath,
    );
    const githubRepositoryParams = buildGithubRepositoryParams(
      localStorageRepository,
      token,
    );
    const readTokenSource = createGithubAppReadTokenSource(
      config.githubAppPrivateKeyPaths ?? [],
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
    const projectRepository = new GraphqlProjectRepository(
      ...githubRepositoryParams,
      localStorageCacheRepository,
    );
    const issueRepository = new ApiV3CheerioRestIssueRepository(
      apiV3IssueRepository,
      restIssueRepository,
      graphqlProjectItemRepository,
      localStorageCacheRepository,
      projectRepository,
      new SystemDateRepository(),
      ...githubRepositoryParams,
      realSleep,
      readTokenSource,
      createConsoleStatusChangeNotifier(config),
    );
    const issueCommentRepository = new GitHubIssueCommentRepository(
      token,
      localStorageCacheRepository,
    );

    const rawAllowedIssueAuthors = config.allowedIssueAuthors;
    const allowedIssueAuthors = rawAllowedIssueAuthors
      ? rawAllowedIssueAuthors
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : null;

    const useCase = new CheckIssueReviewReadinessUseCase(
      issueRepository,
      issueCommentRepository,
    );

    const result = await useCase.run({
      issueUrl: options.issueUrl,
      allowedIssueAuthors,
      labelsAsLlmAgentName: config.labelsAsLlmAgentName ?? null,
      labelsNotRequiringPullRequest:
        config.labelsNotRequiringPullRequest ?? null,
      developerAgentNames: config.developerAgentNames ?? null,
      defaultAgentName: config.defaultAgentName ?? null,
    });

    process.stdout.write(`${JSON.stringify(result)}\n`);
  });

export const extractOwnerRepoFromGithubUrl = (
  url: string,
): { owner: string; repo: string } | null => {
  const match = url.match(/github\.com\/([^/]+)\/([^/]+)/);
  if (match === null) {
    return null;
  }
  return { owner: match[1], repo: match[2] };
};

const buildConsoleErrorReporter = (
  workflowImprovementIssueUrl: string | null,
  issueRepository: IssueRepository | null,
):
  | ((
      error: unknown,
      requestPath: string,
      requestBody?: Record<string, unknown>,
    ) => Promise<void>)
  | null => {
  if (workflowImprovementIssueUrl === null || issueRepository === null) {
    return null;
  }
  const ownerRepo = extractOwnerRepoFromGithubUrl(workflowImprovementIssueUrl);
  if (ownerRepo === null) {
    return null;
  }
  const useCase = new ConsoleErrorReportUseCase(issueRepository);
  return async (
    error: unknown,
    requestPath: string,
    requestBody?: Record<string, unknown>,
  ): Promise<void> => {
    await useCase.run({
      error,
      owner: ownerRepo.owner,
      repo: ownerRepo.repo,
      requestPath,
      requestBody,
    });
  };
};

const runServeWeb = async (options: ServeWebOptions): Promise<void> => {
  const config = loadConfigFile(options.configFilePath);

  const accessToken = config.consoleAccessToken;
  if (!accessToken) {
    console.error(
      'consoleAccessToken is required. Provide it via the config file.',
    );
    process.exit(1);
  }

  const startupTime = new Date();
  const reportReplacementRecordError = (message: string): void =>
    console.error(`consoleAccessTokenReplacementRecord: ${message}`);
  const isPreviousConsoleAccessTokenClampWarning = (warning: string): boolean =>
    warning.startsWith(
      'previousConsoleAccessTokenExpiresAt is more than 7 days ahead of startup and was shortened',
    );

  const previousResolution = resolvePreviousConsoleAccessToken({
    currentToken: accessToken,
    previousToken: config.previousConsoleAccessToken,
    previousExpiresAt: config.previousConsoleAccessTokenExpiresAt,
    now: startupTime,
  });
  if (previousResolution.warning !== null) {
    if (isPreviousConsoleAccessTokenClampWarning(previousResolution.warning)) {
      reportPreviousConsoleAccessTokenWarnings({
        warnings: [previousResolution.warning],
        reportError: console.error,
      });
    } else {
      console.warn(previousResolution.warning);
    }
  }
  const previousListResolution = resolvePreviousConsoleAccessTokens({
    currentToken: accessToken,
    previousToken: config.previousConsoleAccessToken,
    previousExpiresAt: config.previousConsoleAccessTokenExpiresAt,
    entries: config.previousConsoleAccessTokens,
    now: startupTime,
  });
  for (const warning of previousListResolution.warnings) {
    if (warning === previousResolution.warning) continue;
    if (isPreviousConsoleAccessTokenClampWarning(warning)) {
      reportPreviousConsoleAccessTokenWarnings({
        warnings: [warning],
        reportError: console.error,
      });
    } else {
      console.warn(warning);
    }
  }

  let port = DEFAULT_WEB_PORT;
  if (options.port !== undefined) {
    const parsedPort = Number(options.port);
    if (
      !Number.isFinite(parsedPort) ||
      !Number.isInteger(parsedPort) ||
      parsedPort <= 0 ||
      parsedPort > 65535
    ) {
      console.error(
        'Invalid value for --port. It must be a positive integer between 1 and 65535.',
      );
      process.exit(1);
    }
    port = parsedPort;
  }

  const replacementRecordFilePath =
    defaultConsoleAccessTokenReplacementRecordFilePath({
      env: process.env,
      homeDirectory: os.homedir(),
      configFilePath: options.configFilePath,
      port,
    });
  const replacementRecordMirrorFilePath =
    defaultConsoleAccessTokenReplacementRecordBackupFilePath({
      env: process.env,
      homeDirectory: os.homedir(),
      configFilePath: options.configFilePath,
      port,
    });
  const replacementStore = createConsoleAccessTokenReplacementStoreAtStartup({
    filePath: replacementRecordFilePath,
    mirrorFilePath: replacementRecordMirrorFilePath,
    currentToken: accessToken,
    now: startupTime,
    clock: () => new Date(),
    reportError: reportReplacementRecordError,
    reportInfo: (message) => console.log(message),
    revokedTokenSha256s: config.revokedConsoleAccessTokenSha256,
  });

  const hasHttpsPort = options.httpsPort !== undefined;
  const hasAcmeIpAddress = options.acmeIpAddress !== undefined;
  if (hasHttpsPort !== hasAcmeIpAddress) {
    console.error('--httpsPort and --acmeIpAddress must be provided together.');
    process.exit(1);
  }
  let httpsPort: number | undefined;
  if (options.httpsPort !== undefined) {
    if (!/^[0-9]+$/.test(options.httpsPort)) {
      console.error(
        'Invalid value for --httpsPort. It must be a positive integer between 1 and 65535.',
      );
      process.exit(1);
    }
    const parsedHttpsPort = Number(options.httpsPort);
    if (
      !Number.isFinite(parsedHttpsPort) ||
      !Number.isInteger(parsedHttpsPort) ||
      parsedHttpsPort <= 0 ||
      parsedHttpsPort > 65535
    ) {
      console.error(
        'Invalid value for --httpsPort. It must be a positive integer between 1 and 65535.',
      );
      process.exit(1);
    }
    httpsPort = parsedHttpsPort;
    if (httpsPort === port) {
      console.error('--httpsPort and --port must be different.');
      process.exit(1);
    }
  }
  if (
    options.acmeIpAddress !== undefined &&
    !isIpv4Address(options.acmeIpAddress)
  ) {
    console.error(
      'Invalid value for --acmeIpAddress. It must be a valid IPv4 address.',
    );
    process.exit(1);
  }

  const token = process.env.GH_TOKEN;
  if (!token) {
    console.error('GH_TOKEN environment variable is required');
    process.exit(1);
  }

  const projectUrl = config.projectUrl;
  if (!projectUrl) {
    console.error(
      'projectUrl is required. Provide it via the config file or project README.',
    );
    process.exit(1);
  }

  const dashboardProjectNames = parseDashboardProjectNames(
    options.dashboardProjectNames,
  );

  const projectName = config.projectName ?? 'default';
  const localStorageRepository = new LocalStorageRepository();
  const cachePath = projectCacheDirectory(projectName);
  const localStorageCacheRepository = new LocalStorageCacheRepository(
    localStorageRepository,
    cachePath,
  );
  const githubRepositoryParams = buildGithubRepositoryParams(
    localStorageRepository,
    token,
  );
  const readTokenSource = createGithubAppReadTokenSource(
    config.githubAppPrivateKeyPaths ?? [],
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
    new SystemDateRepository(),
    ...githubRepositoryParams,
    realSleep,
    readTokenSource,
    undefined,
    true,
  );

  const resolveGithubToken = createConsoleGithubTokenResolver(
    token,
    config.consoleProjects ?? null,
    config.consoleGithubTokens ?? null,
    projectRepositoryListsByPjcodeLoad(
      config.consoleProjectConfigDirectory ?? null,
      config.consoleProjects ?? null,
    ),
  );
  const pjcodeToProjectUrl = buildPjcodeToProjectUrl(
    projectName,
    projectUrl,
    config.consoleProjects ?? null,
  );
  const resolveProjectName = createConsoleRepositoryProjectNameResolver(
    pjcodeToProjectUrl,
    projectRepositoryListsByPjcodeLoad(
      config.consoleProjectConfigDirectory ?? null,
      config.consoleProjects ?? null,
    ),
  );
  const resolveGithubTokenByRepository =
    createConsoleGithubTokenResolverByRepository(
      token,
      config.consoleProjects ?? null,
      config.consoleGithubTokens ?? null,
      projectRepositoryListsByPjcodeLoad(
        config.consoleProjectConfigDirectory ?? null,
        config.consoleProjects ?? null,
      ),
    );
  const resolveGithubTokenByProjectUrl =
    createConsoleGithubTokenResolverByProjectUrl(
      token,
      config.consoleProjects ?? null,
      config.consoleGithubTokens ?? null,
    );
  const consoleDataOutputDir =
    options.consoleDataOutputDir ?? config.consoleDataOutputDir ?? null;
  const consoleActionStoreDir =
    consoleDataOutputDir ?? defaultConsoleActionsDir();
  const rateLimitWriteQueue = createFileRateLimitWriteQueue(
    path.join(consoleActionStoreDir, 'rate-limit-write-queue.json'),
  );
  const resolveLocalStorageCacheRepositoryForCacheKey =
    createProjectCacheRepositoryByCacheKeyResolver({
      localStorageRepository,
      cacheDirectoryOf: projectCacheDirectory,
      startupCacheKey: projectName,
      startupCache: localStorageCacheRepository,
    });
  const buildIssueRepositoryForTokenAndCacheKey =
    createRepositoryByTokenAndCacheKeyBuilder<IssueRepository>({
      startupCacheKey: projectName,
      startupToken: token,
      startupRepository: issueRepository,
      buildRepository: (
        repositoryToken: string,
        cacheKey: string,
      ): IssueRepository => {
        const repositoryParams = buildGithubRepositoryParams(
          localStorageRepository,
          repositoryToken,
        );
        const cacheRepository =
          resolveLocalStorageCacheRepositoryForCacheKey(cacheKey);
        return new ApiV3CheerioRestIssueRepository(
          new ApiV3IssueRepository(...repositoryParams),
          new RestIssueRepository(...repositoryParams),
          new GraphqlProjectItemRepository(...repositoryParams),
          cacheRepository,
          new GraphqlProjectRepository(...repositoryParams, cacheRepository),
          new SystemDateRepository(),
          ...repositoryParams,
          undefined,
          undefined,
          undefined,
          true,
        );
      },
    });
  const buildIssueRepositoryForToken = (
    repositoryToken: string,
  ): IssueRepository =>
    buildIssueRepositoryForTokenAndCacheKey(repositoryToken, projectName);
  const resolveTokenCandidates = createConsoleGithubTokenCandidatesResolver(
    token,
    config.consoleProjects ?? null,
    config.consoleGithubTokens ?? null,
  );
  const resolveReadRotatingIssueRepository =
    await buildReadIssueRepositoryResolver(
      config.consoleGithubAppPrivateKeyPaths,
      mintReadOnlyTokensFromKeyPaths,
      buildIssueRepositoryForToken,
      resolveGithubToken,
      resolveProjectName,
      Date.now,
      resolveProjectName,
      resolveGithubTokenByRepository,
      (repositoryToken) =>
        readGithubRateLimitQuota(repositoryToken, fetchGithubRateLimitJson),
      new Set(
        Object.entries(config.consoleProjects ?? {})
          .filter(([, projectUrl]) => isUserOwnedProjectUrl(projectUrl))
          .map(([projectName]) => projectName),
      ),
    );
  const rawResolveIssueRepository = (url: string): IssueRepository => {
    const reference = extractRepositoryReference(url);
    return withConsoleGithubTokenFallback(
      resolveReadRotatingIssueRepository(url),
      () =>
        reference === null
          ? token
          : resolveGithubTokenByRepository(reference.owner, reference.repo),
      reference?.owner ?? null,
      resolveTokenCandidates,
      buildIssueRepositoryForToken,
    );
  };
  const resolveIssueRepository = (
    issueOrPullRequestUrl: string,
  ): IssueRepository =>
    wrapWithRateLimitWriteQueue({
      target: rawResolveIssueRepository(issueOrPullRequestUrl),
      methodNames: [
        ...CONSOLE_RATE_LIMIT_WRITE_METHODS,
        ...CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
      ],
      journalOnlyMethodNames: [
        'createNewIssue',
        'addIssueToProject',
        'updateIssue',
        'updateIssueCommentBody',
        'getOrCreateLabel',
      ],
      tokenKey: issueOrPullRequestUrl,
      queue: rateLimitWriteQueue,
      now: () => new Date(),
      log: console.log,
      currentExpectedStatusName,
    });
  const resolveGithubTokenForItemUrl =
    createConsoleGithubTokenResolverByItemUrl(
      resolveGithubToken,
      resolveGithubTokenByRepository,
    );
  const buildProjectRepositoryForTokenAndCacheKey =
    createRepositoryByTokenAndCacheKeyBuilder<GraphqlProjectRepository>({
      startupCacheKey: projectName,
      startupToken: token,
      startupRepository: projectRepository,
      buildRepository: (
        repositoryToken: string,
        cacheKey: string,
      ): GraphqlProjectRepository =>
        new GraphqlProjectRepository(
          ...buildGithubRepositoryParams(
            localStorageRepository,
            repositoryToken,
          ),
          resolveLocalStorageCacheRepositoryForCacheKey(cacheKey),
        ),
    });
  const resolveCacheKeyForProjectUrl =
    createConsoleCacheKeyResolverByProjectUrl(projectName, pjcodeToProjectUrl);
  const resolvePrimaryProjectRepository = (
    url: string,
  ): GraphqlProjectRepository =>
    createConsoleProjectRepositoryResolver(
      resolveGithubToken,
      (repositoryToken: string) =>
        buildProjectRepositoryForTokenAndCacheKey(
          repositoryToken,
          resolveCacheKeyForProjectUrl(url),
        ),
      resolveGithubTokenByProjectUrl,
    )(url);
  const rawResolveProjectRepository =
    createConsoleProjectRepositoryByUrlResolver<GraphqlProjectRepository>({
      resolveCacheKeyForProjectUrl,
      resolveGithubToken,
      resolveGithubTokenByProjectUrl,
      resolveTokenCandidates,
      buildProjectRepositoryForTokenAndCacheKey,
    });
  const resolveIssueRepositoryForProjectUrl =
    createConsoleProjectRepositoryByUrlResolver<IssueRepository>({
      resolveCacheKeyForProjectUrl,
      resolveGithubToken,
      resolveGithubTokenByProjectUrl,
      resolveTokenCandidates,
      buildProjectRepositoryForTokenAndCacheKey:
        buildIssueRepositoryForTokenAndCacheKey,
    });
  const resolveProjectRepository = (
    projectUrl: string,
  ): GraphqlProjectRepository =>
    wrapWithRateLimitWriteQueue({
      target: rawResolveProjectRepository(projectUrl),
      methodNames: CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
      journalOnlyMethodNames: ['updateStoryList', 'updateStoryOptionColor'],
      tokenKey: projectUrl,
      queue: rateLimitWriteQueue,
      now: () => new Date(),
      log: console.log,
      currentExpectedStatusName,
    });
  const resolveQueuedWriteTarget = createQueuedWriteTargetResolver({
    resolveProjectTarget: (projectUrl) =>
      rawResolveProjectRepository(projectUrl),
    resolveRepositoryTarget: (owner, repo) =>
      buildIssueRepositoryForToken(resolveGithubTokenByRepository(owner, repo)),
    projectMethodNames: CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
    repositoryMethodNames: [
      ...CONSOLE_RATE_LIMIT_WRITE_METHODS,
      ...CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS,
    ],
  });

  const isPjcodeConfigured = createPjcodeConfigChecker(pjcodeToProjectUrl);
  const resolvePjcodeForProjectUrl =
    createConsoleProjectUrlToPjcodeResolver(pjcodeToProjectUrl);
  const resolveProjectIssuesCacheRepositoryForPjcode =
    createProjectIssuesCacheRepositoryResolver(
      projectName,
      new ProjectIssuesCacheRepository(localStorageCacheRepository),
      (pjcode: string) =>
        new ProjectIssuesCacheRepository(
          new LocalStorageCacheRepository(
            localStorageRepository,
            projectCacheDirectory(pjcode),
          ),
        ),
    );
  const {
    resolve: resolveProject,
    invalidate: invalidateProject,
    updateEntry: updateProjectCacheEntry,
  } = createConsoleProjectResolver(
    pjcodeToProjectUrl,
    createConsoleProjectLoader(
      resolveProjectRepository,
      (targetProjectUrl: string, targetProjectId: string) =>
        resolveProjectIssuesCacheRepositoryForPjcode(
          resolvePjcodeForProjectUrl(targetProjectUrl),
        ).readProject(targetProjectId),
      (message: string) => console.error(message),
    ),
  );

  const uiDistDir = path.join(__dirname, '..', 'console', 'ui-dist');
  const inTmuxDataDir = options.inTmuxDataDir ?? DEFAULT_IN_TMUX_DATA_DIR;
  const dashboardDir = options.dashboardDir ?? DEFAULT_DASHBOARD_DIR;
  const dashboardDataDir =
    options.dashboardDataDir ?? DEFAULT_DASHBOARD_DATA_DIR;
  const fleetConfigFilePath = resolveFleetConfigFilePath(
    options.fleetConfigFilePath ?? null,
  );
  const workflowImprovementIssueUrl =
    loadWorkflowImprovementIssueUrl(fleetConfigFilePath);
  const fleetTaskCreateUrl = loadFleetTaskCreateUrl(fleetConfigFilePath);
  const liveSessionRepositoryInstance = new OpenAiLiveSessionRepository();
  const liveSessionSidebandInstance = new OpenAiLiveSessionSideband();

  const consoleErrorReporter = buildConsoleErrorReporter(
    workflowImprovementIssueUrl,
    issueRepository,
  );

  startInTmuxByHumanListRefresher({
    dataDir: inTmuxDataDir,
    resolveBindings: createInTmuxListRefresherBindingsResolver({
      pjcodeToProjectUrl,
      resolveProject,
      resolveGithubTokenByProjectUrl,
      onError: (message) => console.error(message),
    }),
    intervalMs: 60000,
    onError: (message) =>
      console.error(`Failed to refresh in-tmux-by-human list: ${message}`),
  });
  const consoleWebPush = consoleWebPushOptionsFromConfig(config);

  const server = await startWebServer({
    accessToken,
    previousAccessToken: previousResolution.previous,
    previousAccessTokens: previousListResolution.previous,
    consoleAccessTokenReplacementStore: replacementStore,
    revokedConsoleAccessTokenSha256: config.revokedConsoleAccessTokenSha256,
    uiDistDir,
    consoleDataOutputDir,
    ...(consoleWebPush === undefined ? {} : { consoleWebPush }),
    consoleCachedFirstNavigationEnabled:
      config.consoleCachedFirstNavigationEnabled === true,
    consoleTimeTrackingSelection: config.consoleTimeTrackingSelection,
    consoleActionStoreDir,
    inTmuxDataDir,
    dashboardDir,
    dashboardDataDir,
    dashboardProjectNames,
    warmIssueCachesAtStart: true,
    dashboardProjectConfigDirectory:
      config.consoleProjectConfigDirectory ?? null,
    dashboardProjectUrls: pjcodeToProjectUrl,
    fleetTaskCreateUrl,
    resolveGithubToken,
    resolveGithubTokenCandidates: resolveTokenCandidates,
    resolveGithubTokenByRepository,
    issueRepository,
    liveSessionRepository: liveSessionRepositoryInstance,
    liveSessionCloser: liveSessionSidebandInstance,
    liveSessionSideband: liveSessionSidebandInstance,
    resolveIssueRepository,
    resolveIssueRepositoryForProjectUrl,
    resolveUnqueuedIssueRepository: resolveReadRotatingIssueRepository,
    resolveProject,
    isPjcodeConfigured,
    isRepositoryConfigured: (owner, repository) =>
      resolveProjectName(owner, repository) !== null,
    resolveProjectRepository,
    resolveUnqueuedProjectRepository: resolvePrimaryProjectRepository,
    invalidateProject,
    updateProjectCacheEntry,
    issueAttachmentRepository: new LocalCommandIssueAttachmentRepository(
      new NodeLocalCommandRunner(),
      resolveGithubTokenForItemUrl,
    ),
    enableConsoleV2IssueOperations:
      options.enableConsoleV2IssueOperations === true,
    issueTitleStateCache: new IssueTitleStateCache(),
    pullRequestStatusCache: new PullRequestStatusCache(),
    consoleErrorReporter,
    port,
    httpsPort,
    acmeIpAddress: options.acmeIpAddress,
    acmeDataDirectory:
      options.acmeDataDirectory ?? path.join(tdpmCacheDirectory(), 'acme'),
    acmeServerUrl: options.acmeServerUrl ?? LETS_ENCRYPT_STAGING_DIRECTORY_URL,
  });
  registerConsoleStopSignalHandlers({
    drain: () =>
      drainWebServer(server, { timeoutMs: CONSOLE_STOP_DRAIN_TIMEOUT_MS }),
    processHandle: process,
  });
  startConsoleAgentCommentWake({
    projects: consoleAgentCommentWakeProjectsBuild({
      consoleProjects: config.consoleProjects ?? null,
      consoleGithubTokens: config.consoleGithubTokens ?? null,
      consoleProjectConfigDirectory:
        config.consoleProjectConfigDirectory ?? null,
      defaultToken: token,
      localStorageRepository,
      logError: (message) => console.error(message),
    }),
    wakeLog: new FileSystemAgentCommentWakeLogRepository(),
    logError: (message) => console.error(message),
  });
  const runConsoleRateLimitWriteResend = createNonOverlappingRunner(() =>
    resendConsoleQueuedWrites({
      queue: rateLimitWriteQueue,
      resolveTarget: resolveQueuedWriteTarget,
      confirmAcceptedBeforeRestart: (item) =>
        confirmAcceptedConsoleCreate(item, rawResolveIssueRepository),
      now: () => new Date(),
      log: console.log,
      shouldSend: createLiveIssueReplayGuard({
        readLiveIssue: async (tokenKey, item) => {
          const repository = rawResolveIssueRepository(tokenKey);
          if (item.method === 'updateStatus') {
            const project = item.args[0];
            if (!isProjectArgument(project)) {
              throw new Error('queued status write has no project to check');
            }
            const boardIssue = await repository.get(tokenKey, project);
            return boardIssue === null
              ? null
              : {
                  status: boardIssue.status,
                  title: boardIssue.title,
                  body: boardIssue.body,
                  labels: boardIssue.labels,
                  state: boardIssue.state,
                };
          }
          if (CONSOLE_RATE_LIMIT_PROJECT_WRITE_METHODS.includes(item.method)) {
            const projectArgumentIndex =
              item.method === 'updateNextActionDate' ||
              item.method === 'setIssueAgentField' ||
              item.method === 'setDependedIssueUrl'
                ? 1
                : 0;
            const project = item.args[projectArgumentIndex];
            if (!isProjectArgument(project)) {
              throw new Error(
                `queued ${item.method} write has no project to check`,
              );
            }
            const boardIssue = await repository.get(tokenKey, project);
            return boardIssue === null
              ? null
              : {
                  status: boardIssue.status,
                  title: boardIssue.title,
                  body: boardIssue.body,
                  labels: boardIssue.labels,
                  state: boardIssue.state,
                  story: boardIssue.story,
                  nextActionDate:
                    boardIssue.nextActionDate === null
                      ? null
                      : boardIssue.nextActionDate.toISOString().slice(0, 10),
                  nextActionHour: boardIssue.nextActionHour,
                  agentOptionId: boardIssue.agentOptionId ?? null,
                  dependedIssueUrls: boardIssue.dependedIssueUrls,
                };
          }
          if (
            item.method === 'approvePullRequest' ||
            item.method === 'mergePullRequest'
          ) {
            const pullRequest = await repository.getPullRequestDetail(tokenKey);
            return pullRequest === null
              ? null
              : { headSha: pullRequest.headSha ?? null };
          }
          const issue = await repository.getIssueByUrl(tokenKey, {
            bypassCache: true,
          });
          return issue === null
            ? null
            : {
                status: issue.status,
                title: issue.title,
                body: issue.body,
                labels: issue.labels,
                state: issue.state,
              };
        },
        log: console.log,
        resolveTarget: resolveQueuedWriteTarget,
      }),
    }).then(() => undefined),
  );
  const resendConsoleRateLimitWrites = (): void => {
    void runWithoutRateLimitWait(runConsoleRateLimitWriteResend).catch(
      (error: unknown) => {
        console.error(
          `[console-write-queue] resend failure ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
  };
  resendConsoleRateLimitWrites();
  const rateLimitWriteResendTimer = setInterval(
    resendConsoleRateLimitWrites,
    30_000,
  );
  rateLimitWriteResendTimer.unref();
  console.log(`TDPM web server listening on port ${port}`);
};

const addServeWebOptions = (command: Command): Command =>
  command
    .requiredOption(
      '--configFilePath <path>',
      'Path to config file for tower defence management',
    )
    .option(
      '--port <number>',
      `Port for the web HTTP server (default: ${DEFAULT_WEB_PORT})`,
    )
    .option('--httpsPort <port>', 'Port for the opt-in HTTPS server')
    .option(
      '--enableConsoleV2IssueOperations',
      'Enable console V2 issue operation writes',
    )
    .option(
      '--acmeIpAddress <ipv4>',
      "IPv4 address for the Let's Encrypt certificate",
    )
    .option(
      '--acmeDataDirectory <dir>',
      "Directory for Let's Encrypt certificate data",
    )
    .option(
      '--acmeServerUrl <url>',
      'ACME directory URL (default: staging; pass the production directory URL explicitly)',
    )
    .option(
      '--consoleDataOutputDir <path>',
      'Directory where console data files are written and served from',
    )
    .option(
      '--inTmuxDataDir <path>',
      `Directory containing the flat in-tmux-by-human static JSON files served at /in-tmux-by-human/*.json (default: ${DEFAULT_IN_TMUX_DATA_DIR})`,
    )
    .option(
      '--dashboardDir <path>',
      `Directory containing the static dashboard HTML fragment tdpm.txt served at /tdpm.txt when compose mode is not active (default: ${DEFAULT_DASHBOARD_DIR})`,
    )
    .option(
      '--dashboardDataDir <path>',
      'Directory containing the dashboard data files (projects/<projectName>.json, machine-status.json, token-status.json, codex-seven-day-window/<projectName>.json); when set and at least one listed project has its own data file present the server composes the /tdpm.txt fragment live from whatever data is available, showing -- for any project without a file, otherwise it falls back to serving the static tdpm.txt from --dashboardDir (unset when not configured)',
    )
    .option(
      '--dashboardProjectNames <names>',
      'Comma-separated project names, in display order, for the dashboard project grid; the display label of each project is its first 2 characters, which must be unique across the listed names',
    )
    .option(
      '--fleetConfigFilePath <path>',
      'Path to the fleet-wide YAML config file; falls back to the TDPM_FLEET_CONFIG environment variable. Reads workflowImprovementIssueUrl for error reporting.',
    );

addServeWebOptions(program.command('serveWeb'))
  .description(
    'Start the local TDPM web server (console tabs, dashboard, and in-tmux session list)',
  )
  .action(async (options: ServeWebOptions) => {
    await runServeWeb(options);
  });

addServeWebOptions(program.command('serveConsole'))
  .description('Deprecated alias for serveWeb. Use serveWeb instead.')
  .action(async (options: ServeWebOptions) => {
    await runServeWeb(options);
  });

program
  .command('serveConsoleDev')
  .option(
    '--port <number>',
    'Port for the console development server; when omitted, the OS assigns a free port that is printed at startup',
  )
  .action((options: { port?: string }) => runServeConsoleDevCommand(options));

program
  .command('selectOauthToken')
  .description(
    'Print exactly one Claude Code OAuth token chosen by a rate-limit-aware filter. Among rate-limit-eligible tokens the choice is weighted-random, with each token weighted by its per-token selectionWeight (default 1) multiplied by how urgent its 7d window is (the free share of that window times 168 divided by the hours left before it resets, with those hours floored at 1), so a token holding unused allowance that resets soon is chosen more often. When every eligible weight is identical, the choice stays deterministic and no random draw is made. The token string is written to stdout (pipeable); the per-candidate decision trace is written to stderr. Exits non-zero when no token passes the filter.',
  )
  .option(
    '--tokenListJsonPath <path>',
    'Path to the JSON array of { name, token, selectionWeight? } records. selectionWeight is an optional positive number (default 1) that biases how often this token is chosen among rate-limit-eligible candidates; a smaller weight is chosen proportionally less often and never bypasses eligibility filtering or starves a sole eligible token. Falls back to the CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH environment variable.',
  )
  .option(
    '--cacheDir <path>',
    'Directory holding per-token rate-limit cache files. Falls back to the TDPM_RATELIMIT_CACHE_DIR environment variable, then to ${XDG_CACHE_HOME:-~/.cache}/tdpm/ratelimit.',
  )
  .action((options: SelectOauthTokenOptions) => {
    const handler = new OauthTokenSelectHandler();
    const output = handler.handle({
      tokenListJsonPath: options.tokenListJsonPath ?? null,
      cacheDirectory: options.cacheDir ?? null,
      nowEpochSeconds: Date.now() / 1000,
    });

    for (const line of output.diagnostics) {
      console.error(line);
    }

    if (output.selectedToken === null) {
      process.exit(1);
    }

    process.stdout.write(`${output.selectedToken}\n`);
  });

program
  .command('selectLiveSessionOauthToken')
  .description(
    'Print exactly one Claude Code OAuth token chosen for a new live interactive session. With --sessionName, the command keeps the previous dispatch token within one hour of its recorded end and records only the chosen token fingerprint (16 hexadecimal characters), never a token value. The choice is deterministic. Each rate-limit-eligible token gets a concurrent session limit of maxConcurrentSessionCount (default 10), scaled by its per-token selectionWeight (default 1). That limit is held at full value while the free share of the 5h window is at or above fullSpeedFiveHourFreeRatio (default 0.5) and is tapered in proportion below it, and it is further capped at the number of sessions the free 5h share sustains until the 5h window resets, at fiveHourShareConsumedPerSessionHour (default 0.05) of the window per session-hour and never more than a full window spread over 5 hours carries; it never drops under 1. Eligible tokens are ordered by 7d reset soonest first, then by fewer live sessions (every running Claude Code process holding the token counts, keyed by CLAUDE_CONFIG_DIR, else CLAUDE_CODE_SESSION_ID, else its process id). The first token with fewer live sessions than the lower of its limit and the sessions needed to drain its 7d window by 72 hours before reset is chosen. The sessions needed are the 7d free ratio divided by the hours left until that deadline, times sevenDayShareConsumedPerSessionHour (default 0.003, the share of the 7d window one session uses in an hour), rounded up; a token whose reset is within 72 hours needs its limit. When no token passes that, the first token with a free slot under its limit is chosen, and when every eligible token is at its limit the token least over its limit after one more session is returned. The token string is written to stdout (pipeable); the per-candidate decision trace is written to stderr. Exits non-zero when no token passes the filter.',
  )
  .option(
    '--tokenListJsonPath <path>',
    'Path to the JSON array of { name, token, selectionWeight? } records. selectionWeight is an optional positive number (default 1) that scales this token concurrent live session limit; a smaller weight allows fewer simultaneous sessions and never bypasses eligibility filtering or starves a sole eligible token. Falls back to the CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH environment variable.',
  )
  .option(
    '--cacheDir <path>',
    'Directory holding per-token rate-limit cache files. Falls back to the TDPM_RATELIMIT_CACHE_DIR environment variable, then to ${XDG_CACHE_HOME:-~/.cache}/tdpm/ratelimit.',
  )
  .option(
    '--fleetConfigFilePath <path>',
    'Path to the fleet-wide YAML config file holding the liveSessionOauthTokenSelection mapping (maxConcurrentSessionCount, fullSpeedFiveHourFreeRatio, minFiveHourFreeRatio, minSevenDayFreeRatio, fiveHourShareConsumedPerSessionHour, sevenDayShareConsumedPerSessionHour). Falls back to the TDPM_FLEET_CONFIG environment variable; when neither is set the built-in values are used. A key the file omits keeps its built-in value, and an unreadable file or an out-of-range value is reported as an error instead of being ignored.',
  )
  .option(
    '--sessionName <name>',
    'Session name; keeps the previous dispatch token within one hour of its recorded end and records only the chosen token fingerprint.',
  )
  .action((options: SelectLiveSessionOauthTokenOptions) => {
    let selectionSettings: ReturnType<
      typeof loadLiveSessionOauthTokenSelectionSettings
    >;
    try {
      selectionSettings = loadLiveSessionOauthTokenSelectionSettings(
        resolveFleetConfigFilePath(options.fleetConfigFilePath ?? null),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(message);
      return process.exit(1);
    }
    const handler = new LiveSessionOauthTokenSelectHandler();
    const output = handler.handle({
      tokenListJsonPath: options.tokenListJsonPath ?? null,
      cacheDirectory: options.cacheDir ?? null,
      nowEpochSeconds: Date.now() / 1000,
      selectionSettings,
      sessionName: options.sessionName ?? null,
    });

    for (const line of output.diagnostics) {
      console.error(line);
    }

    if (output.selectedToken === null) {
      process.exit(1);
    }

    process.stdout.write(`${output.selectedToken}\n`);
  });

program
  .command('recordLiveSessionOauthTokenDispatchEnd')
  .description(
    'Record only the end time of the live-session dispatch under the session name; never records a token.',
  )
  .requiredOption('--sessionName <name>', 'Session name whose dispatch ended')
  .option(
    '--cacheDir <path>',
    'Directory holding the dispatch record. Falls back to the TDPM_RATELIMIT_CACHE_DIR environment variable, then to ${XDG_CACHE_HOME:-~/.cache}/tdpm/ratelimit.',
  )
  .action((options: RecordLiveSessionOauthTokenDispatchEndOptions) => {
    const diagnostic = recordDispatchEnd(
      previousDispatchRecordPathOf(
        resolveCacheDirectory(options.cacheDir ?? null),
      ),
      options.sessionName,
      Date.now() / 1000,
    );
    if (diagnostic !== null) {
      console.error(diagnostic);
      process.exit(1);
    }
  });

program
  .command('backfillStatusTransitions')
  .description(
    'Record the status transitions, fetched from GitHub, of the project issues whose createdAt or updatedAt is on or after a UTC date. Issues already in the status transition log are not appended again. Prints the selected count, appended count, rate-limit stop flag and pending issue URLs as JSON.',
  )
  .requiredOption(
    '--configFilePath <path>',
    'Path to config file for tower defence management (projectUrl and optional projectName)',
  )
  .requiredOption(
    '--since <YYYY-MM-DD>',
    'UTC calendar date; issues created or updated on or after its midnight are backfilled',
  )
  .action(async (options: { configFilePath: string; since: string }) => {
    let since: string;
    try {
      since = parseBackfillSince(options.since);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
    const token = process.env.GH_TOKEN;
    if (!token) {
      console.error('GH_TOKEN environment variable is required');
      process.exit(1);
    }
    const configFileValues = loadConfigFile(options.configFilePath);
    const projectUrl = configFileValues.projectUrl;
    if (!projectUrl) {
      console.error('projectUrl is required in the config file');
      process.exit(1);
    }
    const projectName = configFileValues.projectName ?? 'default';
    const localStorageRepository = new LocalStorageRepository();
    const cachePath = projectCacheDirectory(projectName);
    const localStorageCacheRepository = new LocalStorageCacheRepository(
      localStorageRepository,
      cachePath,
    );
    const githubRepositoryParams = buildGithubRepositoryParams(
      localStorageRepository,
      token,
    );
    const readTokenSource = createGithubAppReadTokenSource(
      configFileValues.githubAppPrivateKeyPaths ?? [],
    );
    const projectRepository = new GraphqlProjectRepository(
      ...githubRepositoryParams,
      localStorageCacheRepository,
    );
    const issueRepository = new ApiV3CheerioRestIssueRepository(
      new ApiV3IssueRepository(...githubRepositoryParams, readTokenSource),
      new RestIssueRepository(...githubRepositoryParams, readTokenSource),
      new GraphqlProjectItemRepository(...githubRepositoryParams),
      localStorageCacheRepository,
      projectRepository,
      new SystemDateRepository(),
      ...githubRepositoryParams,
      realSleep,
      readTokenSource,
      createConsoleStatusChangeNotifier(configFileValues),
    );
    const projectId = await projectRepository.findProjectIdByUrl(projectUrl);
    if (!projectId) {
      console.error(`No project found for projectUrl ${projectUrl}`);
      process.exit(1);
    }
    const { issues } = await issueRepository.getAllIssues(projectId);
    const graphqlRateLimitFloor = loadPreparationWorkerSettings(
      resolveFleetConfigFilePath(null),
    ).graphqlRateLimitFloor;
    const storedState = await new NodeFileStatusSyncStateRepository(
      statusTransitionSyncStateFilePathOf(projectName),
    ).read();
    const owners = ownersOf({
      issueUrls: issues.map((issue) => issue.url),
      storedIssueUrls: Object.keys(storedState.statusByIssueUrl),
    });
    const initialQuota = await readGithubRateLimitQuota(
      token,
      fetchGithubRateLimitJson,
    );
    const searchResult = await searchIssueSummariesOfOwners({
      owners,
      projectId,
      since,
      until: new Date().toISOString().slice(0, 10),
      graphqlRateLimitFloor,
      initialRemainingGraphqlRequestCount: initialQuota?.graphql ?? null,
      fetchGraphql: (query) => fetchGraphqlData(token, query),
      onOwnerSearched: ({ owner, issueCount, graphqlCallCount }) => {
        console.error(
          `Searched ${issueCount} issues for ${owner} with ${graphqlCallCount} GraphQL calls; ${issueCount} issues on the project`,
        );
      },
    });
    const recorder = createStatusTransitionRecorder({
      projectName,
      ghToken: token,
      loadGraphqlRateLimitFloor: () =>
        loadPreparationWorkerSettings(resolveFleetConfigFilePath(null))
          .graphqlRateLimitFloor,
    });
    const { selectedIssueUrls, result } =
      await backfillStatusTransitionsOfIssues({
        issues,
        since,
        recorder,
        projectId,
        searchedIssues: searchResult.issues,
      });
    if (
      searchResult.stoppedForRateLimit ||
      searchResult.unsearchedOwners.length > 0
    ) {
      for (const owner of searchResult.unsearchedOwners) {
        console.error(`Owner was not searched: ${owner}`);
      }
    }
    for (const [owner, windows] of Object.entries(
      searchResult.truncatedWindowsByOwner,
    )) {
      for (const window of windows) {
        console.error(`Owner search was truncated: ${owner} on ${window}`);
      }
    }
    if (
      searchResult.stoppedForRateLimit ||
      searchResult.unsearchedOwners.length > 0 ||
      Object.values(searchResult.truncatedWindowsByOwner).some(
        (windows) => windows.length > 0,
      )
    ) {
      process.exitCode = 2;
    }
    process.stdout.write(
      `${JSON.stringify({ since, selectedIssueCount: selectedIssueUrls.length, ...result }, null, 2)}\n`,
    );
  });

program
  .command('aggregateStatusTransitions')
  .description(
    'Read one status transition log file and print the per-UTC-day Preparation summary as CSV. Makes no GitHub API call.',
  )
  .requiredOption(
    '--filePath <path>',
    'JSON Lines status transition log, e.g. <cache base>/tdpm/cache/{projectName}/status-transitions.jsonl',
  )
  .action(async (options: { filePath: string }) => {
    process.stdout.write(
      await renderStatusTransitionCsvOfFile(options.filePath),
    );
  });

program
  .command('countInTmuxByHumanSessionsPerToken')
  .description(
    'Print, per Claude Code OAuth token, the count of live interactive sessions (cl-launched Claude processes carrying CLAUDE_CODE_OAUTH_TOKEN and CLAUDE_CODE_SESSION_ID with a --name <issue-url> argument, excluding processes with a -p or --print argument) whose issue is currently in GitHub Project Status "In Tmux by human". One tab-separated line per token (<tokenName>\\t<count>) is written to stdout; the decision trace is written to stderr. Token values are never printed.',
  )
  .requiredOption(
    '--configFilePath <path>',
    'Path to config file for tower defence management',
  )
  .option('--projectUrl <url>', 'GitHub project URL (optional)')
  .option(
    '--tokenListJsonPath <path>',
    'Path to the JSON array of { name, token } records. Falls back to the claudeCodeOauthTokenListJsonPath config value, then to the CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH environment variable.',
  )
  .action(async (options: CountInTmuxByHumanSessionsPerTokenOptions) => {
    const token = process.env.GH_TOKEN;
    if (!token) {
      console.error('GH_TOKEN environment variable is required');
      process.exit(1);
    }

    const configFileValues = loadConfigFile(options.configFilePath);

    const cliOverrides: ConfigFile = {
      projectUrl: options.projectUrl,
    };

    const tempProjectUrl =
      cliOverrides.projectUrl ?? configFileValues.projectUrl;

    let readmeOverrides: ProjectReadmeConfig = {};
    if (tempProjectUrl) {
      const readme = await fetchProjectReadme(tempProjectUrl, token);
      if (readme) {
        readmeOverrides = parseProjectReadmeConfig(readme, tempProjectUrl);
      }
    }

    const config = mergeConfigs(
      configFileValues,
      cliOverrides,
      readmeOverrides,
    );

    const projectUrl = config.projectUrl;
    if (!projectUrl) {
      console.error(
        'projectUrl is required. Provide via --projectUrl, config file, or project README.',
      );
      process.exit(1);
    }

    const projectName = config.projectName ?? 'default';
    const localStorageRepository = new LocalStorageRepository();
    const cachePath = projectCacheDirectory(projectName);
    const localStorageCacheRepository = new LocalStorageCacheRepository(
      localStorageRepository,
      cachePath,
    );
    const githubRepositoryParams = buildGithubRepositoryParams(
      localStorageRepository,
      token,
    );
    const readTokenSource = createGithubAppReadTokenSource(
      config.githubAppPrivateKeyPaths ?? [],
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
      new SystemDateRepository(),
      ...githubRepositoryParams,
      realSleep,
      readTokenSource,
      createConsoleStatusChangeNotifier(config),
    );

    const projectId = await projectRepository.findProjectIdByUrl(projectUrl);
    if (!projectId) {
      console.error(`No project found for projectUrl ${projectUrl}`);
      process.exit(1);
    }

    const { issues } = await issueRepository.getAllIssues(projectId);

    const handler = new InTmuxByHumanSessionTokenCountHandler();
    const output = handler.handle({
      tokenListJsonPath:
        options.tokenListJsonPath ??
        config.claudeCodeOauthTokenListJsonPath ??
        null,
      issues,
    });

    for (const line of output.diagnostics) {
      console.error(line);
    }

    for (const line of output.lines) {
      process.stdout.write(`${line}\n`);
    }
  });

program
  .command('killTmuxSession')
  .description(
    'Cleanly kill a tmux session by running tmux kill-session and stopping its cl-*.scope systemd --user unit. Use --session <name> to kill another named session, or --self to terminate the current session from inside it.',
  )
  .option('--session <name>', 'Name of the tmux session to kill')
  .option(
    '--self',
    'Terminate the current session by stopping its own cl-*.scope systemd user unit, derived from /proc/self/cgroup',
  )
  .action(async (options: KillTmuxSessionOptions) => {
    if (!options.session && !options.self) {
      console.error('Either --session <name> or --self is required');
      process.exit(1);
    }
    if (options.session && options.self) {
      console.error('--session and --self cannot be used together');
      process.exit(1);
    }

    const localCommandRunner = new NodeLocalCommandRunner();
    const tmuxSessionRepository = new NodeTmuxSessionRepository(
      localCommandRunner,
    );

    if (options.self) {
      await tmuxSessionRepository.killOwnSession();
    } else if (options.session) {
      await tmuxSessionRepository.killSession(options.session);
    }
  });

program
  .command('removePullRequestProjectItems')
  .description(
    'List every item in a GitHub Project V2 board, back up the identifier, URL, Status value, and story value of every item whose content is a pull request to --backupFilePath, then remove each of those pull-request items from the board.',
  )
  .requiredOption('--projectId <projectId>', 'GitHub Project V2 node ID')
  .requiredOption(
    '--backupFilePath <path>',
    'File path to write the JSON backup of matched pull-request items before deletion',
  )
  .action(async (options: RemovePullRequestProjectItemsOptions) => {
    const token = process.env.GH_TOKEN;
    if (!token) {
      console.error('GH_TOKEN environment variable is required');
      process.exit(1);
    }
    const localStorageRepository = new LocalStorageRepository();
    const graphqlProjectItemRepository = new GraphqlProjectItemRepository(
      localStorageRepository,
      token,
    );
    const useCase = new PullRequestProjectItemRemoveUseCase(
      buildProjectItemRepositoryFromGraphqlProjectItemRepository(
        graphqlProjectItemRepository,
      ),
    );
    const matchedItems = await useCase.findPullRequestItems(options.projectId);
    localStorageRepository.write(
      options.backupFilePath,
      JSON.stringify(matchedItems, null, 2),
    );
    const { succeededUrls, failures } = await useCase.removeItems(
      options.projectId,
      matchedItems,
    );
    console.log(
      `removePullRequestProjectItems: matched ${matchedItems.length}, removed ${succeededUrls.length}, failed ${failures.length}. Backup written to ${options.backupFilePath}`,
    );
    if (failures.length > 0) {
      console.error(
        `removePullRequestProjectItems: failed to remove ${failures.length} item(s): ${JSON.stringify(failures)}`,
      );
      process.exitCode = 1;
    }
  });

program
  .command('ownerCallFileAppend')
  .description(
    'Append one owner call as a YAML document to the per-session owner call file. The project the session belongs to is resolved from the in-tmux-by-human data in the data directory, and a session no project lists is written under NA. The file is created when it does not exist, and every later call is appended after the existing documents so the oldest call stays first. Nothing is written to stdout on success.',
  )
  .requiredOption('--session <name>', 'tmux session name that raised the call')
  .requiredOption(
    '--calledAt <timestamp>',
    'Time the call was raised, as UTC ISO-8601 with second precision and a trailing Z',
  )
  .requiredOption(
    '--body-file <path>',
    'Path to the file holding the call body; the body is read from a file because it is multi-line and can be long',
  )
  .option(
    '--inTmuxDataDir <path>',
    `Directory the owner call files are written under, the same directory serveWeb serves them from (default: ${DEFAULT_IN_TMUX_DATA_DIR})`,
  )
  .action((options: OwnerCallFileAppendOptions) => {
    if (!isOwnerCallCalledAtValid(options.calledAt)) {
      console.error(
        '--calledAt must be a UTC ISO-8601 timestamp with second precision and a trailing Z, for example 2026-08-14T04:22:28Z',
      );
      return process.exit(1);
    }
    const dataDir = options.inTmuxDataDir ?? DEFAULT_IN_TMUX_DATA_DIR;
    ownerCallFileAppend({
      dataDir,
      projectCode: ownerCallProjectCodeInInTmuxByHumanData(
        dataDir,
        options.session,
      ),
      ownerCall: {
        sessionName: options.session,
        calledAt: options.calledAt,
        body: fs.readFileSync(options.bodyFile, 'utf-8'),
      },
    });
  });

program
  .command('ownerCallFileDelete')
  .description(
    'Delete the owner call file of one session, whichever project directory holds it, so a session that moved between projects after its call was appended leaves nothing behind. It succeeds when the file is already absent, so a reset that runs twice is not an error. Nothing is written to stdout on success.',
  )
  .requiredOption('--session <name>', 'tmux session name that raised the call')
  .option(
    '--inTmuxDataDir <path>',
    `Directory the owner call files are written under, the same directory serveWeb serves them from (default: ${DEFAULT_IN_TMUX_DATA_DIR})`,
  )
  .action((options: OwnerCallFileDeleteOptions) => {
    ownerCallFileDeleteInEveryProject({
      dataDir: options.inTmuxDataDir ?? DEFAULT_IN_TMUX_DATA_DIR,
      sessionName: options.session,
    });
  });

program
  .command('attachOrCreate')
  .description(
    'Attach to an existing tmux session registered for the given issue URL, or create a new one. Looks up the cl session registry via cl-scope-lib.sh to find a registered session name; if that session is still alive it attaches to it, otherwise creates a new interactive session running cl for the issue URL.',
  )
  .requiredOption(
    '--issueUrl <url>',
    'GitHub issue URL to attach to or create a session for',
  )
  .action(async (options: AttachOrCreateOptions) => {
    const localCommandRunner = new NodeLocalCommandRunner();
    const tmuxSessionRepository = new NodeTmuxSessionRepository(
      localCommandRunner,
    );
    const scopeLibPath = secretaryScopeLibPath();
    await tmuxSessionRepository.attachOrCreateInteractiveSession(
      options.issueUrl,
      scopeLibPath,
    );
  });

program
  .command('archive-unresumable-session')
  .description(
    'Move aside the conversation record of a session that ended because its prompt exceeded the model context limit or because the model safeguards stopped it, so the next launch for that task starts a fresh conversation instead of resuming a record that can never load. Reads the finished run stream-json log, and acts only when it holds a terminal result record whose is_error is true and either whose result is "Prompt is too long" or whose safety_stops is a number greater than 0; a result with safety_stops 0 and a usage limit termination do not match. Writes "no-op" to stdout and changes nothing when no such record is present, and "archived <destination path>" when the record is moved. The conversation record is moved, never deleted, so it stays recoverable. Exits 1 naming the expected source path when the record the log points at is absent.',
  )
  .requiredOption(
    '--log-file <path>',
    'Path to the finished run stream-json log',
  )
  .requiredOption(
    '--session-dir <path>',
    'Directory holding conversation records named <session-id>.jsonl',
  )
  .requiredOption(
    '--archive-dir <path>',
    'Destination directory the conversation record is moved into; created when it does not exist',
  )
  .action((options: ArchiveUnresumableSessionOptions) => {
    const output = unresumableSessionArchive({
      logFilePath: options.logFile,
      sessionDir: options.sessionDir,
      archiveDir: options.archiveDir,
    });
    if (output.stdout !== null) {
      console.log(output.stdout);
    }
    if (output.stderr !== null) {
      console.error(output.stderr);
    }
    if (output.exitCode !== 0) {
      return process.exit(output.exitCode);
    }
  });

program
  .command('select-resumable-session')
  .description(
    'Decide whether a dispatched worker resumes an earlier claude session of the same task and agent, and which session id it passes to claude --resume. Writes that session id followed by a newline to stdout, or nothing when the worker starts a new claude session, and writes each "Session resumption: ..." line to stderr. A transcript file is a regular <session id>.jsonl file whose name does not start with a dot; it is a candidate only when its first line contains "customTitle":"<session name>". A candidate is not resumable when it is archived under --archive-root, or when its last main-chain assistant entry is the "Prompt is too long" API error. In --session-dir the resumable candidate with the newest modification time is selected, a tie going to the ascending file name. When --session-dir yields none, the transcript files of every --other-session-dir are ranked together by modification time, a tie going to the directory given first and then to the ascending file name; a directory equal to --session-dir and a transcript file whose file name also exists in --session-dir are skipped. A selected transcript file without an entry time starts a new claude session. A transcript file selected from another session directory is copied into --session-dir, created with mode 700 when absent, keeping its mode and times, together with its session id directory <session id>/; the source stays where it is. Exits 0 in every case above.',
  )
  .requiredOption(
    '--session-name <name>',
    'Name the worker claude session is started with (claude --name); a transcript file is a candidate only when its first line contains "customTitle":"<name>"',
  )
  .requiredOption(
    '--session-dir <path>',
    'Session directory holding the transcript files (<session id>.jsonl) of the current working directory of the worker; claude --resume <session id> finds transcript files only in this directory',
  )
  .requiredOption(
    '--archive-root <path>',
    'Directory archive-unresumable-session moves transcript files into; a transcript file is archived when <archive-root>/<session id>.jsonl or <archive-root>/<directory>/<session id>.jsonl exists',
  )
  .option(
    '--other-session-dir <path>',
    'Session directory of another worktree of the same repository, searched when --session-dir yields no resumable transcript file; repeatable, and of transcript files with the same modification time the one in the directory given first wins',
    (otherSessionDir: string, previousOtherSessionDirs: string[]) => [
      ...previousOtherSessionDirs,
      otherSessionDir,
    ],
    [],
  )
  .action((options: SelectResumableSessionOptions) => {
    const output = resumableSessionSelect({
      now: new Date(),
      sessionName: options.sessionName,
      sessionDir: options.sessionDir,
      otherSessionDirs: options.otherSessionDir,
      archiveRoot: options.archiveRoot,
    });
    if (output.stdout !== null) {
      console.log(output.stdout);
    }
    output.stderrLines.forEach((stderrLine) => console.error(stderrLine));
    if (output.exitCode !== 0) {
      return process.exit(output.exitCode);
    }
  });

program
  .command('check-issue-silent-dispatch-allowed')
  .description(
    'Parse owner/repo/issue-number from --issue-url, fetch that issue body via the GitHub REST API using the GH_TOKEN environment variable, and evaluate it with isSilentDispatchAllowedByIssueBody. Exits 0 when silent dispatch is allowed for this issue, 1 when it is not, and 2 with a diagnostic on stderr when the URL cannot be parsed or the GitHub API call fails. Writes nothing to stdout for exit codes 0 or 1.',
  )
  .requiredOption('--issue-url <url>', 'GitHub issue URL')
  .action(async (options: CheckIssueSilentDispatchAllowedOptions) => {
    const token = process.env.GH_TOKEN;
    if (!token) {
      console.error('GH_TOKEN environment variable is required');
      return process.exit(2);
    }
    const output = await checkIssueSilentDispatchAllowed({
      issueUrl: options.issueUrl,
      ghToken: token,
    });
    if (output.stdout !== null) {
      console.log(output.stdout);
    }
    if (output.stderr !== null) {
      console.error(output.stderr);
    }
    return process.exit(output.exitCode);
  });

program
  .command('workerRequestTextRead')
  .description(
    'Print the request text a worker session receives for one issue, "Take ownership of <issue url>", followed by one newline to stdout and exit 0. The worker launcher passes the printed text to the worker session unchanged, so this CLI identifies worker processes by their -p or --print argument while keeping the request text in one place. Reads nothing and changes nothing.',
  )
  .requiredOption(
    '--issueUrl <url>',
    'GitHub issue URL the worker session takes ownership of',
  )
  .action((options: WorkerRequestTextReadOptions) => {
    console.log(workerRequestTextOf(options.issueUrl));
  });

const storyGateCommandOutputPrintAndExit = (
  output: StoryGateCommandOutput,
): never => {
  if (output.stdout !== null) {
    console.log(output.stdout);
  }
  if (output.stderr !== null) {
    console.error(output.stderr);
  }
  return process.exit(output.exitCode);
};

program
  .command('checkStoryGate')
  .description(
    'Evaluate the deterministic part of the story gate for one issue using the GitHub token selected for the issue owner by --configFilePath, falling back to the GH_TOKEN environment variable: board cache and live Story lookup, Story adoption from linked tasks, story issue lookup, closed, already-routed and merged-without-specification checks, and approved-specification detection. Writes story-gate-result.json and the story issue body and comment files into --outputDirectory, prints the result JSON as the last stdout line and exits 0. Exits 2 with a diagnostic on stderr when GH_TOKEN is missing, the URL is invalid, a configured token is blank or a GitHub request fails with a status other than 404 and is not a rate limit. Exits 3 when GitHub rate limits a request; the last stderr line is then {"rateLimited":true,"resetAt":"<ISO 8601 UTC>"}, and resetAt is null when GitHub gives no reset time.',
  )
  .requiredOption('--issueUrl <url>', 'GitHub issue URL')
  .requiredOption(
    '--agentName <name>',
    'Name of the agent running the gate; checked against the agents list of the project and against --triageAgentName',
  )
  .requiredOption(
    '--triageAgentName <name>',
    'Name of the triage agent; when it equals --agentName and the Story cannot be resolved, the result reason is TRIAGE_AGENT_CANNOT_ROUTE_TO_SELF. The gate never routes the issue to another agent',
  )
  .requiredOption(
    '--specificationAgentName <name>',
    'Name of the specification agent; accepted but not read by checkStoryGate (startSpecificationTask reads its own --specificationAgentName)',
  )
  .requiredOption(
    '--configDirectory <path>',
    'Directory holding the project config files whose org and agents keys are read',
  )
  .requiredOption(
    '--outputDirectory <path>',
    'Directory the result JSON and story issue files are written to',
  )
  .option(
    '--configFilePath <path>',
    'Console config file whose consoleProjects and consoleGithubTokens select the GitHub token for the issue owner; GH_TOKEN is used when omitted or when no pjcode matches the owner. A missing or malformed file exits with code 1.',
  )
  .option('--dryRun', 'Send no GraphQL mutation', false)
  .action(async (options: CheckStoryGateOptions) =>
    storyGateCommandOutputPrintAndExit(
      await checkStoryGate({
        issueUrl: options.issueUrl,
        agentName: options.agentName,
        triageAgentName: options.triageAgentName,
        specificationAgentName: options.specificationAgentName,
        configDirectory: options.configDirectory,
        outputDirectory: options.outputDirectory,
        dryRun: options.dryRun === true,
        ghToken: process.env.GH_TOKEN,
        configFilePath: options.configFilePath,
      }),
    ),
  );

program
  .command('serveInboundMessageIngest')
  .requiredOption('--configFilePath <path>', 'YAML config file')
  .option(
    '--tokenConfigFilePath <path>',
    'optional TDPM project config YAML file containing claudeCodeOauthTokenListJsonPath; otherwise CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH is used',
  )
  .requiredOption('--projectCode <code>', 'project code')
  .option(
    '--dryRun',
    'run one read-only cycle (this is the default unless --live is given)',
    false,
  )
  .option(
    '--live',
    'acknowledge deliveries and write tasks, labels, state and subscriptions',
    false,
  )
  .action(
    (options: {
      configFilePath: string;
      tokenConfigFilePath?: string;
      projectCode: string;
      dryRun?: boolean;
      live?: boolean;
    }) => {
      if (options.dryRun === true && options.live === true)
        throw new Error('--dryRun and --live cannot be used together');
      return serveInboundMessageIngest(
        {
          configFilePath: options.configFilePath,
          projectCode: options.projectCode,
          dryRun: options.live !== true,
          tokenConfigFilePath: options.tokenConfigFilePath,
        },
        new NodeLocalCommandRunner(),
      );
    },
  );

program
  .command('ingestInboundMessages')
  .description(
    'Run the inbound message triage for one configured project on a JSON file of messages (see the inboundMessageIngest section of the config file) and print the per-message outcomes as JSON. Exits 1 when any message failed, 3 when a message was rate-limited and none failed, and 0 otherwise; failed and unjudged messages stay unprocessed and are retried by the next run.',
  )
  .requiredOption(
    '--configFilePath <path>',
    'YAML config file holding the inboundMessageIngest section',
  )
  .requiredOption(
    '--projectCode <code>',
    'projectCode of the inboundMessageIngest.projects entry to process the messages for',
  )
  .requiredOption(
    '--messagesFilePath <path>',
    'JSON file holding an array of inbound messages',
  )
  .option(
    '--tokenConfigFilePath <path>',
    'optional TDPM project config YAML file containing claudeCodeOauthTokenListJsonPath; otherwise CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH is used',
  )
  .action(async (options: IngestInboundMessagesCliOptions) => {
    const operationsConfig = readInboundOperationsConfig(
      options.configFilePath,
    );
    const commandRunner = new NodeLocalCommandRunner();
    const inboundStatusWake = inboundStatusWakeUseCaseOf({
      projectUrl: projectOf(operationsConfig, options.projectCode).operations
        .projectUrl,
      ownerSenderIds: operationsConfig.ownerSenderIds,
      ownMailboxDomains: readInboundOwnMailboxDomains(options.configFilePath),
      stateDirectoryPath: operationsConfig.operations.stateDirectoryPath,
      askWrittenByPerson: askWrittenByPersonFnOf({
        ingest: operationsConfig.ingest,
        projectCode: options.projectCode,
        runner: commandRunner,
        tokenListJsonPath: inboundTriageTokenListJsonPathOf(options),
      }),
    });
    const nowIso = new Date().toISOString();
    const recorder = inboundOutcomeRecorderOfFiles({
      configFilePath: options.configFilePath,
      projectCode: options.projectCode,
      messagesFilePath: options.messagesFilePath,
      nowIso,
    });
    const result = await ingestInboundMessages(
      {
        configFilePath: options.configFilePath,
        projectCode: options.projectCode,
        messagesFilePath: options.messagesFilePath,
        tokenConfigFilePath: options.tokenConfigFilePath,
      },
      new NodeLocalCommandRunner(),
      undefined,
      undefined,
      inboundStatusWake,
      recorder.recordBeforeMark,
    );
    process.stdout.write(
      `${JSON.stringify({ outcomes: result.outcomes, triageUsages: result.triageUsages }, null, 2)}\n`,
    );
    await persistInboundIngestRecords({
      configFilePath: options.configFilePath,
      projectCode: options.projectCode,
      messagesFilePath: options.messagesFilePath,
      outcomes: recorder.unrecordedOutcomesOf(result.outcomes),
      nowIso,
    });
    process.exitCode = ingestExitCodeOf(result.outcomes);
  });

const inboundOperationCommand = (name: string) =>
  program
    .command(name)
    .requiredOption('--configFilePath <path>')
    .requiredOption('--projectCode <code>')
    .option('--dryRun', 'Print intended writes without changing state', false)
    .option(
      '--tokenConfigFilePath <path>',
      'optional TDPM project config YAML file containing claudeCodeOauthTokenListJsonPath',
    );

inboundOperationCommand('wakeInboundRecordedIssues').action(
  async (options: InboundOperationCliOptions) => {
    const repositories = inboundGithubRepositories(
      inboundReadTokenSourceOf(options),
      createConsoleStatusChangeNotifier(loadConfigFile(options.configFilePath)),
    );
    const nowIso = new Date().toISOString();
    const result = await runWakeInboundRecordedIssues(
      { ...options, nowIso },
      repositories,
    );
    const interimReply = await runInboundInterimReplyTimer(
      { ...options, nowIso },
      {
        taskRepository: new GhCliInboundTaskRepository(
          new NodeLocalCommandRunner(),
          inboundAssigneeLoginOf(
            loadConfigFile(options.configFilePath).manager,
          ),
        ),
      },
    );
    process.stdout.write(
      `${JSON.stringify({ ...result, interimReply }, null, 2)}\n`,
    );
    process.exitCode =
      result.failed.length > 0 || interimReply.failed.length > 0 ? 1 : 0;
  },
);

program
  .command('scheduleInboundInterimReply')
  .requiredOption('--configFilePath <path>')
  .requiredOption('--issueUrl <url>')
  .requiredOption('--threadKey <key>')
  .requiredOption('--receivedAtIso <iso>')
  .requiredOption('--dueAtIso <iso>')
  .option('--channel <channel>')
  .option('--messageId <id>')
  .option(
    '--dryRun',
    'Print the reservation without writing the interim reply state file',
    false,
  )
  .action(
    async (options: {
      configFilePath: string;
      issueUrl: string;
      threadKey: string;
      receivedAtIso: string;
      dueAtIso: string;
      channel?: string;
      messageId?: string;
      dryRun: boolean;
    }) => {
      try {
        const result = await runScheduleInboundInterimReply(options);
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } catch (error) {
        process.stderr.write(
          `scheduleInboundInterimReply failed: ${error instanceof Error ? error.message : String(error)}\n`,
        );
        process.exitCode = 1;
      }
    },
  );

inboundOperationCommand('runInboundTriageCheck').action(
  async (options: InboundOperationCliOptions) => {
    const managerLogin = inboundAssigneeLoginOf(
      loadConfigFile(options.configFilePath).manager,
    );
    const result = await runInboundTriageCheck(
      { ...options, nowIso: new Date().toISOString() },
      {
        commandRunner: new NodeLocalCommandRunner(),
        taskRepository: new GhCliInboundTaskRepository(
          new NodeLocalCommandRunner(),
          managerLogin,
        ),
      },
    );
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode =
      result.kind === 'failed' ||
      (result.kind === 'checked' && result.failedFollowUps.length > 0)
        ? 1
        : 0;
  },
);

inboundOperationCommand('ingestSlackInboundMessages').action(
  async (options: InboundOperationCliOptions) => {
    const config = readInboundOperationsConfig(options.configFilePath);
    const slack = config.operations.slack;
    if (slack === null) {
      console.log(
        'Slack inbound ingest skipped: inboundMessageIngest.slack is not configured',
      );
      return;
    }
    const botToken = fs.readFileSync(slack.botTokenFilePath, 'utf8').trim();
    const userSlackSource =
      slack.userTokenFilePath === undefined
        ? undefined
        : new SlackWebApiInboundUserSourceRepository({
            userToken: fs.readFileSync(slack.userTokenFilePath, 'utf8').trim(),
            ...(slack.userTokenCookieFilePath === undefined
              ? {}
              : {
                  userTokenCookie: fs
                    .readFileSync(slack.userTokenCookieFilePath, 'utf8')
                    .trim(),
                }),
          });
    const result = await runIngestSlackInboundMessages(
      { ...options, nowIso: new Date().toISOString() },
      {
        commandRunner: new NodeLocalCommandRunner(),
        slackSource: new SlackWebApiInboundSourceRepository({
          botToken,
          channelTypes: slack.channelTypes,
        }),
        userSlackSource,
      },
    );
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode =
      result.channelFailures.length > 0 ||
      result.outcomes.some((outcome) => outcome.outcome === 'failed')
        ? 1
        : 0;
  },
);

program
  .command('setIssueStoryIfUnset')
  .description(
    'Write the named Story option to the issue project item only while its live Story is empty or NO STORY, then read it back. Prints a JSON result whose outcome is WRITTEN, SKIPPED_DRY_RUN, LIVE_STORY_ALREADY_SET, OPTION_NOT_ACTIVE, ISSUE_NOT_IN_PROJECT or READ_BACK_MISMATCH and exits 0. The GitHub token for the issue owner is selected by --configFilePath, falling back to GH_TOKEN. Exits 2 on a missing GH_TOKEN, an invalid URL, a blank configured token or a failed GitHub request other than a rate limit. Exits 3 when GitHub rate limits a request; the last stderr line is then {"rateLimited":true,"resetAt":"<ISO 8601 UTC>"}, and resetAt is null when GitHub gives no reset time.',
  )
  .requiredOption('--issueUrl <url>', 'GitHub issue URL')
  .requiredOption('--story <name>', 'Story option name to write')
  .option(
    '--configFilePath <path>',
    'Console config file whose consoleProjects and consoleGithubTokens select the GitHub token for the issue owner; GH_TOKEN is used when omitted or when no pjcode matches the owner. A missing or malformed file exits with code 1.',
  )
  .option('--dryRun', 'Send no GraphQL mutation', false)
  .action(async (options: SetIssueStoryIfUnsetOptions) =>
    storyGateCommandOutputPrintAndExit(
      await setIssueStoryIfUnset({
        issueUrl: options.issueUrl,
        story: options.story,
        dryRun: options.dryRun === true,
        ghToken: process.env.GH_TOKEN,
        configFilePath: options.configFilePath,
      }),
    ),
  );

program
  .command('startSpecificationTask')
  .description(
    'Set the issue Agent field to --specificationAgentName and its Status to Awaiting Workspace, then read both back. Prints a JSON result whose outcome is STARTED, ISSUE_CLOSED, AGENT_OPTION_NOT_FOUND, STATUS_OPTION_NOT_FOUND, ISSUE_NOT_IN_PROJECT, READ_BACK_MISMATCH or SKIPPED_DRY_RUN and exits 0. The GitHub token for the issue owner is selected by --configFilePath, falling back to GH_TOKEN. Exits 2 on a missing GH_TOKEN, an invalid URL, a blank configured token or a failed GitHub request other than a rate limit. Exits 3 when GitHub rate limits a request; the last stderr line is then {"rateLimited":true,"resetAt":"<ISO 8601 UTC>"}, and resetAt is null when GitHub gives no reset time.',
  )
  .requiredOption('--issueUrl <url>', 'GitHub issue URL')
  .requiredOption(
    '--specificationAgentName <name>',
    'Agent option name to set on the issue',
  )
  .option(
    '--configFilePath <path>',
    'Console config file whose consoleProjects and consoleGithubTokens select the GitHub token for the issue owner; GH_TOKEN is used when omitted or when no pjcode matches the owner. A missing or malformed file exits with code 1.',
  )
  .option('--dryRun', 'Send no GraphQL mutation', false)
  .action(async (options: StartSpecificationTaskOptions) =>
    storyGateCommandOutputPrintAndExit(
      await startSpecificationTask({
        issueUrl: options.issueUrl,
        specificationAgentName: options.specificationAgentName,
        dryRun: options.dryRun === true,
        ghToken: process.env.GH_TOKEN,
        configFilePath: options.configFilePath,
      }),
    ),
  );

export const reportFatalErrorAndExit = (error: unknown): void => {
  console.error(sanitizeErrorForLogging(error));
  process.exit(1);
};

const buildCliErrorReporter = (): {
  useCase: CliErrorReportUseCase;
  owner: string;
  repo: string;
} | null => {
  const token = process.env.GH_TOKEN;
  const targetRepo = process.env.TDPM_ERROR_REPORT_REPOSITORY;
  if (!token || !targetRepo) {
    return null;
  }
  const slashIndex = targetRepo.indexOf('/');
  if (slashIndex <= 0 || slashIndex === targetRepo.length - 1) {
    return null;
  }
  const owner = targetRepo.slice(0, slashIndex);
  const repo = targetRepo.slice(slashIndex + 1);
  const localStorageRepository = new LocalStorageRepository();
  const githubRepositoryParams = buildGithubRepositoryParams(
    localStorageRepository,
    token,
  );
  const apiV3IssueRepository = new ApiV3IssueRepository(
    ...githubRepositoryParams,
  );
  const restIssueRepository = new RestIssueRepository(
    ...githubRepositoryParams,
  );
  const useCase = new CliErrorReportUseCase({
    searchIssue: apiV3IssueRepository.searchIssue.bind(apiV3IssueRepository),
    createNewIssue:
      restIssueRepository.createNewIssue.bind(restIssueRepository),
    createCommentByUrl: (issueOrPrUrl: string, commentBody: string) =>
      restIssueRepository.createComment(issueOrPrUrl, commentBody),
    getIssueOrPullRequestComments:
      restIssueRepository.getIssueOrPullRequestComments.bind(
        restIssueRepository,
      ),
  });
  return { useCase, owner, repo };
};

export const runCliProgram = async (
  argv: string[],
  handleFatalError: (error: unknown) => void,
): Promise<void> => {
  installConsoleLogSanitizer();
  let reported = false;

  const safeReport = async (error: unknown): Promise<void> => {
    if (reported) {
      return;
    }
    reported = true;
    const reporter = buildCliErrorReporter();
    if (!reporter) {
      return;
    }
    await reporter.useCase.run({
      error,
      owner: reporter.owner,
      repo: reporter.repo,
      commandLine: argv.join(' '),
    });
  };

  installStandardStreamErrorGuards({
    stdout: process.stdout,
    stderr: process.stderr,
    exit: (code: number) => process.exit(code),
    writeStderrLine: writeStderrLineSynchronously,
    onUnexpectedStreamError: (error: unknown) => {
      void safeReport(error).then(() => {
        reportFatalErrorAndExit(error);
      });
    },
  });
  process.on('uncaughtException', (error: Error) => {
    void safeReport(error).then(() => {
      reportFatalErrorAndExit(error);
    });
  });
  process.on('unhandledRejection', (reason: unknown) => {
    void safeReport(reason).then(() => {
      reportFatalErrorAndExit(reason);
    });
  });

  try {
    await program.parseAsync(argv);
  } catch (error) {
    await safeReport(error);
    handleFatalError(error);
  }
};

/* istanbul ignore next */
if (process.argv && require.main === module) {
  void runCliProgram(process.argv, reportFatalErrorAndExit);
}
