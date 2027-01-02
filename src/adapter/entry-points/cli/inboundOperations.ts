import type { Project } from '../../../domain/entities/Project';
import type { InboundWakePending } from '../../../domain/entities/inboundMessage/InboundTriageRecord';
import { InboundMessageStatusWakeUseCase } from '../../../domain/usecases/InboundMessageStatusWakeUseCase';
import fs from 'fs';
import path from 'path';
import YAML from 'yaml';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import type { InboundTaskRepository } from '../../../domain/usecases/adapter-interfaces/InboundTaskRepository';
import type { InboundNextActionRepository } from '../../../domain/usecases/adapter-interfaces/InboundNextActionRepository';
import type { InboundIssueStatusRepository } from '../../../domain/usecases/adapter-interfaces/InboundIssueStatusRepository';
import type { InboundMessage } from '../../../domain/entities/inboundMessage/InboundMessage';
import type { PersonToUsJudgement } from '../../../domain/services/inboundMessage/inboundStatusWakeTrigger';
import type { InboundSlackSourceRepository } from '../../../domain/usecases/adapter-interfaces/InboundSlackSourceRepository';
import type { InboundUserSlackSourceRepository } from '../../../domain/usecases/adapter-interfaces/InboundUserSlackSourceRepository';
import { parseInboundIngestConfig } from '../../../domain/services/inboundMessage/inboundIngestConfigParse';
import {
  inboundOwnMailboxAddressesOfConfigDocument,
  parseInboundServeConfig,
} from '../../../domain/services/inboundMessage/inboundServeConfigParse';
import { parseInboundOperationsConfig } from '../../../domain/services/inboundMessage/inboundOperationsConfigParse';
import { parseInboundMessages } from '../../../domain/services/inboundMessage/inboundMessagesParse';
import {
  inboundTriageRecordsOf,
  inboundWakePendingOf,
} from '../../../domain/services/inboundMessage/inboundRecordsOf';
import {
  ProcessInboundMessagesUseCase,
  type InboundMessageOutcome,
  type InboundTriageUsage,
} from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import {
  WakeInboundRecordedIssuesUseCase,
  type WakeInboundRecordedIssuesResult,
} from '../../../domain/usecases/WakeInboundRecordedIssuesUseCase';
import {
  RunInboundTriageCheckUseCase,
  type RunInboundTriageCheckResult,
} from '../../../domain/usecases/RunInboundTriageCheckUseCase';
import {
  PollSlackInboundMessagesUseCase,
  SLACK_MENTIONS_CURSOR_KEY,
} from '../../../domain/usecases/PollSlackInboundMessagesUseCase';
import { ClaudeCliInboundTriageRepository } from '../../repositories/ClaudeCliInboundTriageRepository';
import { ClaudeCliInboundWorkNeedGateRepository } from '../../repositories/ClaudeCliInboundWorkNeedGateRepository';
import { NodeFileInboundWorkNeedGateDecisionLog } from '../../repositories/NodeFileInboundWorkNeedGateDecisionLog';
import { NodeFileInboundWorkNeedGateSkippedMessageLog } from '../../repositories/NodeFileInboundWorkNeedGateSkippedMessageLog';
import {
  NoOpInboundWorkNeedGateDecisionLog,
  NoOpInboundWorkNeedGateSkippedMessageLog,
} from '../../repositories/NoOpInboundWorkNeedGateLogs';
import { readInboundWorkNeedGateDutiesText } from '../../repositories/NodeFileInboundWorkNeedGateDuties';
import { inboundOpusCheckFingerprintOf } from '../../repositories/inboundOpusCheckFingerprintHash';
import { inboundOpusCheckFingerprintSourceOf } from '../../../domain/services/inboundMessage/inboundOpusCheckFingerprint';
import {
  buildInboundWorkNeedGateSystemPrompt,
  INBOUND_WORK_NEED_GATE_USER_PROMPT_TEMPLATE,
} from '../../../domain/services/inboundMessage/inboundWorkNeedGate';
import { GhCliInboundTaskRepository } from '../../repositories/GhCliInboundTaskRepository';
import { GitHubIssueCommentRepository } from '../../repositories/GitHubIssueCommentRepository';
import { NodeFileInboundProcessedStateRepository } from '../../repositories/NodeFileInboundProcessedStateRepository';
import { NodeFileInboundTriageLogRepository } from '../../repositories/NodeFileInboundTriageLogRepository';
import { NodeFileInboundWakeStateRepository } from '../../repositories/NodeFileInboundWakeStateRepository';
import { NodeFileInboundOpusCheckStateRepository } from '../../repositories/NodeFileInboundOpusCheckStateRepository';
import { NodeFileInboundSlackCursorRepository } from '../../repositories/NodeFileInboundSlackCursorRepository';
import { NodeFileInboundServeStateRepository } from '../../repositories/NodeFileInboundServeStateRepository';
import {
  releaseNewTaskSlot,
  reserveNewTaskSlot,
} from '../../../domain/services/inboundMessage/newTaskReservation';
import { DryRunInboundTaskRepository } from '../../repositories/DryRunInboundTaskRepository';
import { ReadOnlyInboundProcessedStateRepository } from '../../repositories/ReadOnlyInboundProcessedStateRepository';
import { OauthTokenSelectForTriage } from '../../repositories/OauthTokenSelectForTriage';
import { FileSystemAgentCommentWakeLogRepository } from '../../repositories/FileSystemAgentCommentWakeLogRepository';
import { messageWakeCommentKeyOf } from '../../../domain/usecases/agentCommentWakeRateLimit';
import { FileSystemInboundStatusWakePendingRepository } from '../../repositories/FileSystemInboundStatusWakePendingRepository';
import { askWrittenByPersonOf } from '../../../domain/usecases/askWrittenByPersonOf';
import {
  slackCursorsAfter,
  type SlackCursorMap,
} from '../../../domain/services/inboundMessage/inboundSlackCursor';
import { inboundMessageKeyOf } from '../../../domain/services/inboundMessage/inboundTaskComment';
import { inboundTriageTokenListJsonPathOf } from './inboundTriageTokenListJsonPath';
import { loadConfigFile } from './projectConfig';
import { createConsoleStatusChangeNotifier } from '../../repositories/HttpConsoleStatusChangeNotifier';
import type { StatusChangeNotifier } from '../../../domain/usecases/adapter-interfaces/StatusChangeNotifier';
import { createGithubAppReadTokenSource } from './githubAppTokenMinter';
import type { ReadTokenSource } from '../../repositories/BaseGitHubRepository';
import { inboundAssigneeLoginOf } from './inboundAssigneeLogin';
import { parseInboundOwnerSenderIds } from '../../../domain/services/inboundMessage/inboundOwnerSenderIdsParse';
import {
  parseInboundInterimReplyDueCommentTemplate,
  parseInboundInterimReplyLive,
  parseInboundOwnerReplyBodyNote,
} from '../../../domain/services/inboundMessage/inboundOptionalTextConfigParse';
import {
  RunInboundInterimReplyTimerUseCase,
  type RunInboundInterimReplyTimerResult,
} from '../../../domain/usecases/RunInboundInterimReplyTimerUseCase';
import { interimReplyTimerDryRunOf } from '../../../domain/services/inboundMessage/inboundInterimReply';
import { NodeFileInboundInterimReplyStateRepository } from '../../repositories/NodeFileInboundInterimReplyStateRepository';
import { NodeFileInboundThreadAnswerRepository } from '../../repositories/NodeFileInboundThreadAnswerRepository';
import { GoogleChatSpaceApi } from '../../repositories/GoogleChatSpaceApi';
import { googleServiceAccountClient } from './googleServiceAccountClient';
import type { InboundChatSpaceRepository } from '../../../domain/usecases/adapter-interfaces/InboundChatSpaceRepository';
import { GraphqlProjectInboundIssueStatusRepository } from '../../repositories/GraphqlProjectInboundIssueStatusRepository';
import { GraphqlProjectInboundNextActionRepository } from '../../repositories/GraphqlProjectInboundNextActionRepository';
import { GraphqlProjectInboundIssueCycleSnapshot } from '../../repositories/GraphqlProjectInboundIssueCycleSnapshot';
import { GraphqlProjectRepository } from '../../repositories/GraphqlProjectRepository';
import { ApiV3CheerioRestIssueRepository } from '../../repositories/issue/ApiV3CheerioRestIssueRepository';
import { ApiV3IssueRepository } from '../../repositories/issue/ApiV3IssueRepository';
import { GraphqlProjectItemRepository } from '../../repositories/issue/GraphqlProjectItemRepository';
import { RestIssueRepository } from '../../repositories/issue/RestIssueRepository';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { projectCacheDirectory } from '../../repositories/localStorageCacheDirectory';
import { SystemDateRepository } from '../../repositories/SystemDateRepository';
import { NodeFileInboundCommentLock } from '../../repositories/NodeFileInboundCommentLock';
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const readInboundOperationsConfig = (configFilePath: string) => {
  const document: unknown = YAML.parse(fs.readFileSync(configFilePath, 'utf8'));
  if (!isRecord(document) || document.inboundMessageIngest === undefined)
    throw new Error('config file must have an inboundMessageIngest section');
  const ownerSenderIds = parseInboundOwnerSenderIds(
    document.inboundMessageIngest,
  );
  const ownerReplyTaskBodyNote = parseInboundOwnerReplyBodyNote(
    document.inboundMessageIngest,
  );
  const interimReplyDueCommentTemplate =
    parseInboundInterimReplyDueCommentTemplate(document.inboundMessageIngest);
  // Owner reply handling works only when both wording values are configured.
  const ownerReplyTextsConfigured =
    ownerReplyTaskBodyNote !== null && interimReplyDueCommentTemplate !== null;
  return {
    operations: parseInboundOperationsConfig(document.inboundMessageIngest),
    ingest: parseInboundIngestConfig(document.inboundMessageIngest),
    ownerSenderIds: ownerReplyTextsConfigured ? ownerSenderIds : [],
    ownerReplyTaskBodyNote,
    interimReplyDueCommentTemplate,
    // The timer comments and moves tasks only when this is set to true.
    interimReplyLive: parseInboundInterimReplyLive(
      document.inboundMessageIngest,
    ),
  };
};

export const threadAnswerRepositoryOf = (stateDirectoryPath: string) =>
  new NodeFileInboundThreadAnswerRepository(
    path.join(stateDirectoryPath, 'thread-answers.json'),
  );

const inboundIssueCycleSnapshots = new Map<
  string,
  GraphqlProjectInboundIssueCycleSnapshot
>();

const inboundStatusChangeNotifiers = new Map<string, StatusChangeNotifier>();

export const cycleSnapshotOf = (
  projectUrl: string,
  readTokenSource?: ReadTokenSource,
  statusChangeNotifier?: StatusChangeNotifier,
): GraphqlProjectInboundIssueCycleSnapshot => {
  if (statusChangeNotifier !== undefined)
    inboundStatusChangeNotifiers.set(projectUrl, statusChangeNotifier);
  let snapshot = inboundIssueCycleSnapshots.get(projectUrl);
  if (snapshot === undefined) {
    snapshot = new GraphqlProjectInboundIssueCycleSnapshot({
      projectUrl,
      githubRepositories: () =>
        inboundGithubRepositories(
          readTokenSource,
          inboundStatusChangeNotifiers.get(projectUrl),
        ),
    });
    inboundIssueCycleSnapshots.set(projectUrl, snapshot);
  }
  return snapshot;
};

export const issueStatusRepositoryOf = (
  projectUrl: string,
  readTokenSource: ReadTokenSource | undefined,
  statusChangeNotifier: StatusChangeNotifier,
) =>
  new GraphqlProjectInboundIssueStatusRepository({
    projectUrl,
    githubRepositories: () =>
      inboundGithubRepositories(readTokenSource, statusChangeNotifier),
    snapshot: cycleSnapshotOf(
      projectUrl,
      readTokenSource,
      statusChangeNotifier,
    ),
  });

export const nextActionRepositoryOf = (
  projectUrl: string,
  readTokenSource?: ReadTokenSource,
) =>
  new GraphqlProjectInboundNextActionRepository({
    projectUrl,
    githubRepositories: () => inboundGithubRepositories(readTokenSource),
    snapshot: cycleSnapshotOf(projectUrl, readTokenSource),
  });

const lazyChatSpaceRepositoryOf = (
  configFilePath: string,
): InboundChatSpaceRepository | undefined => {
  const document: unknown = YAML.parse(fs.readFileSync(configFilePath, 'utf8'));
  if (!isRecord(document) || !isRecord(document.inboundMessageIngest))
    return undefined;
  const serve = document.inboundMessageIngest.serve;
  if (!isRecord(serve) || !isRecord(serve.chat)) return undefined;
  if (
    typeof serve.chat.chatServiceAccountKeyFilePath !== 'string' ||
    typeof serve.chat.chatDelegatedUserEmail !== 'string'
  )
    return undefined;
  let loaded: InboundChatSpaceRepository | undefined;
  return {
    isDirectMessageSpace: async (spaceName) => {
      loaded ??= await (async () => {
        const document: unknown = YAML.parse(
          fs.readFileSync(configFilePath, 'utf8'),
        );
        if (!isRecord(document) || !isRecord(document.inboundMessageIngest))
          return undefined;
        const serve = document.inboundMessageIngest.serve;
        if (serve === undefined) return undefined;
        const parsed = parseInboundServeConfig(serve).chat;
        if (
          parsed.chatServiceAccountKeyFilePath === undefined ||
          parsed.chatDelegatedUserEmail === undefined
        )
          return undefined;
        const { google } = await import('googleapis');
        return new GoogleChatSpaceApi(
          google.chat({
            version: 'v1',
            auth: googleServiceAccountClient(
              {
                chatServiceAccountKeyFilePath:
                  parsed.chatServiceAccountKeyFilePath,
                chatDelegatedUserEmail: parsed.chatDelegatedUserEmail,
              },
              (options) => new google.auth.JWT(options),
            ),
          }),
        );
      })();
      if (loaded === undefined)
        throw new Error(
          `chat space repository is not configured; the space of a reservation cannot be classified: ${spaceName}`,
        );
      return loaded.isDirectMessageSpace(spaceName);
    },
  };
};

export const inboundReadTokenSourceOf = (options: {
  configFilePath: string;
  tokenConfigFilePath?: string;
}): ReadTokenSource | undefined => {
  const githubAppPrivateKeyPaths =
    loadConfigFile(options.tokenConfigFilePath ?? options.configFilePath)
      .githubAppPrivateKeyPaths ?? [];
  return githubAppPrivateKeyPaths.length === 0
    ? undefined
    : createGithubAppReadTokenSource(githubAppPrivateKeyPaths);
};

export const inboundGithubRepositories = (
  readTokenSource?: ReadTokenSource,
  statusChangeNotifier?: StatusChangeNotifier,
) => {
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error('GH_TOKEN environment variable is required');
  const localStorageRepository = new LocalStorageRepository();
  const cache = new LocalStorageCacheRepository(
    localStorageRepository,
    projectCacheDirectory('default'),
  );
  const readTokenArguments: [] | [ReadTokenSource] =
    readTokenSource === undefined ? [] : [readTokenSource];
  const projectRepository = new GraphqlProjectRepository(
    localStorageRepository,
    token,
    cache,
  );
  const apiV3IssueRepository = new ApiV3IssueRepository(
    localStorageRepository,
    token,
    ...readTokenArguments,
  );
  const restIssueRepository = new RestIssueRepository(
    localStorageRepository,
    token,
    ...readTokenArguments,
  );
  const graphqlProjectItemRepository = new GraphqlProjectItemRepository(
    localStorageRepository,
    token,
  );
  const issueRepository = new ApiV3CheerioRestIssueRepository(
    apiV3IssueRepository,
    restIssueRepository,
    graphqlProjectItemRepository,
    cache,
    projectRepository,
    new SystemDateRepository(),
    localStorageRepository,
    token,
    undefined,
    readTokenSource,
    statusChangeNotifier,
  );
  return {
    issueRepository,
    projectRepository,
    issueCommentRepository: new GitHubIssueCommentRepository(
      token,
      cache,
      undefined,
      readTokenSource,
    ),
  };
};

export const runInboundInterimReplyTimer = async (
  options: {
    configFilePath: string;
    projectCode: string;
    dryRun: boolean;
    nowIso: string;
    tokenConfigFilePath?: string;
  },
  deps: {
    taskRepository: Pick<InboundTaskRepository, 'commentOnTask'>;
    issueStatusRepository?: InboundIssueStatusRepository;
  },
): Promise<RunInboundInterimReplyTimerResult> => {
  const config = readInboundOperationsConfig(options.configFilePath);
  const { operations } = projectOf(config, options.projectCode);
  const stateDirectoryPath = config.operations.stateDirectoryPath;
  const chatSpaceRepository = lazyChatSpaceRepositoryOf(options.configFilePath);
  return new RunInboundInterimReplyTimerUseCase({
    interimReplyStateRepository: new NodeFileInboundInterimReplyStateRepository(
      path.join(stateDirectoryPath, 'interim-reply-pending.json'),
    ),
    threadAnswerRepository: threadAnswerRepositoryOf(stateDirectoryPath),
    ...(chatSpaceRepository === undefined ? {} : { chatSpaceRepository }),
    issueStatusRepository:
      deps.issueStatusRepository ??
      issueStatusRepositoryOf(
        operations.projectUrl,
        inboundReadTokenSourceOf(options),
        createConsoleStatusChangeNotifier(
          loadConfigFile(options.configFilePath),
        ),
      ),
    taskRepository: deps.taskRepository,
    dueCommentTemplate: config.interimReplyDueCommentTemplate,
    errorSink: (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stdout.write(`inbound ingest failed: ${message}\n`);
    },
  }).execute({
    nowIso: options.nowIso,
    dryRun: interimReplyTimerDryRunOf({
      dryRunGiven: options.dryRun,
      liveConfigured: config.interimReplyLive,
    }),
  });
};

export const projectOf = (
  config: ReturnType<typeof readInboundOperationsConfig>,
  code: string,
) => {
  const ingest = config.ingest.projects.find(
    (project) => project.projectCode === code,
  );
  const operations = config.operations.projects.find(
    (project) => project.projectCode === code,
  );
  if (!ingest || !operations)
    throw new Error(
      `projectCode ${code} is not in inboundMessageIngest.projects`,
    );
  return { ingest, operations };
};
export const runWakeInboundRecordedIssues = async (
  options: {
    configFilePath: string;
    projectCode: string;
    dryRun: boolean;
    nowIso: string;
    tokenConfigFilePath?: string;
  },
  deps: {
    issueRepository: IssueRepository;
    projectRepository: ProjectRepository;
    issueCommentRepository: Pick<
      GitHubIssueCommentRepository,
      'getCommentsFromIssue'
    >;
  },
): Promise<WakeInboundRecordedIssuesResult> => {
  const config = readInboundOperationsConfig(options.configFilePath);
  const { operations } = projectOf(config, options.projectCode);
  return new WakeInboundRecordedIssuesUseCase({
    wakeStateRepository: new NodeFileInboundWakeStateRepository(
      path.join(config.operations.stateDirectoryPath, 'wake-pending.json'),
    ),
    projectRepository: deps.projectRepository,
    issueRepository: deps.issueRepository,
    issueCommentRepository: deps.issueCommentRepository,
    isWokenForMessage: immediateWakeRecordedFor(),
  }).execute({
    projectUrl: operations.projectUrl,
    nowIso: options.nowIso,
    dryRun: options.dryRun,
  });
};
export const readInboundMailboxAddress = (
  configFilePath: string,
): string | undefined => {
  const document: unknown = YAML.parse(fs.readFileSync(configFilePath, 'utf8'));
  if (!isRecord(document) || !isRecord(document.inboundMessageIngest))
    return undefined;
  const serve = document.inboundMessageIngest.serve;
  if (!isRecord(serve) || !isRecord(serve.gmail)) return undefined;
  return typeof serve.gmail.mailboxAddress === 'string'
    ? serve.gmail.mailboxAddress
    : undefined;
};

export const readInboundOwnMailboxAddresses = (
  configFilePath: string,
): string[] =>
  inboundOwnMailboxAddressesOfConfigDocument(
    YAML.parse(fs.readFileSync(configFilePath, 'utf8')),
  );

export const readInboundOwnMailboxDomains = (
  configFilePath: string,
): string[] => {
  const mailboxAddress = readInboundMailboxAddress(configFilePath);
  return mailboxAddress === undefined
    ? []
    : [mailboxAddress.split('@').at(-1) ?? ''];
};
export const runInboundTriageCheck = async (
  options: {
    configFilePath: string;
    projectCode: string;
    dryRun: boolean;
    nowIso: string;
  },
  deps: {
    commandRunner: LocalCommandRunner;
    taskRepository: InboundTaskRepository;
  },
): Promise<RunInboundTriageCheckResult> => {
  const config = readInboundOperationsConfig(options.configFilePath);
  const { ingest } = projectOf(config, options.projectCode);
  const rulesText = fs.readFileSync(
    config.operations.opusCheck.rulesFilePath,
    'utf8',
  );
  const criteriaText = fs.readFileSync(ingest.criteriaFilePath, 'utf8');
  const gateModel = config.ingest.workNeedGate?.model ?? null;
  const gateSystemPrompt =
    config.ingest.workNeedGate === undefined
      ? null
      : buildInboundWorkNeedGateSystemPrompt('', criteriaText);
  const checkFingerprint = inboundOpusCheckFingerprintOf(
    inboundOpusCheckFingerprintSourceOf({
      gateModel,
      gateSystemPrompt,
      gateUserPromptTemplate: INBOUND_WORK_NEED_GATE_USER_PROMPT_TEMPLATE,
      rulesText,
    }),
  );
  const taskRepository = options.dryRun
    ? new DryRunInboundTaskRepository({
        reader: deps.taskRepository,
        intendedActions: [],
      })
    : deps.taskRepository;
  return new RunInboundTriageCheckUseCase({
    opusCheckStateRepository: new NodeFileInboundOpusCheckStateRepository(
      path.join(config.operations.stateDirectoryPath, 'opus-check-state.json'),
    ),
    triageLogRepository: new NodeFileInboundTriageLogRepository(
      path.join(config.operations.stateDirectoryPath, 'triage-log.json'),
    ),
    ...(options.dryRun
      ? {}
      : {
          inboundStatusWake: inboundStatusWakeUseCaseOf({
            projectUrl: projectOf(config, options.projectCode).operations
              .projectUrl,
            ownerSenderIds: config.ownerSenderIds,
            ownMailboxDomains: [
              (readInboundMailboxAddress(options.configFilePath) ?? '')
                .split('@')
                .at(-1) ?? '',
            ],
            stateDirectoryPath: config.operations.stateDirectoryPath,
            askWrittenByPerson: askWrittenByPersonFnOf({
              ingest: config.ingest,
              projectCode: options.projectCode,
              runner: deps.commandRunner,
              tokenListJsonPath: inboundTriageTokenListJsonPathOf(options),
            }),
          }),
        }),
    triageRepository: new ClaudeCliInboundTriageRepository(
      deps.commandRunner,
      new OauthTokenSelectForTriage(inboundTriageTokenListJsonPathOf(options)),
    ),
    taskRepository,
  }).execute({
    nowIso: options.nowIso,
    opusModel: config.operations.opusCheck.model,
    rulesText,
    criteriaText,
    project: ingest,
    dryRun: options.dryRun,
    checkFingerprint,
  });
};
export const inboundOutcomeRecorderOfFiles = (options: {
  configFilePath: string;
  projectCode: string;
  messagesFilePath: string;
  nowIso: string;
}): InboundOutcomeRecorder => {
  const config = readInboundOperationsConfig(options.configFilePath);
  projectOf(config, options.projectCode);
  return inboundOutcomeRecorderOf({
    stateDirectoryPath: config.operations.stateDirectoryPath,
    messages: parseInboundMessages(
      JSON.parse(fs.readFileSync(options.messagesFilePath, 'utf8')),
    ),
    nowIso: options.nowIso,
  });
};

export const persistInboundIngestRecords = async (options: {
  configFilePath: string;
  projectCode: string;
  messagesFilePath: string;
  outcomes: InboundMessageOutcome[];
  nowIso: string;
  mayAlreadyBeRecorded?: boolean;
}): Promise<void> => {
  const config = readInboundOperationsConfig(options.configFilePath);
  projectOf(config, options.projectCode);
  const messages = parseInboundMessages(
    JSON.parse(fs.readFileSync(options.messagesFilePath, 'utf8')),
  );
  await persistInboundRecords({
    stateDirectoryPath: config.operations.stateDirectoryPath,
    isWokenForMessage: immediateWakeRecordedFor(),
    messages,
    outcomes: options.outcomes,
    nowIso: options.nowIso,
    mayAlreadyBeRecorded: options.mayAlreadyBeRecorded,
  });
};
export type InboundOutcomeRecorder = {
  recordBeforeMark: (
    messageOutcomes: readonly InboundMessageOutcome[],
  ) => Promise<void>;
  unrecordedOutcomesOf: (
    outcomes: readonly InboundMessageOutcome[],
  ) => InboundMessageOutcome[];
};
export const inboundOutcomeRecorderOf = (input: {
  stateDirectoryPath: string;
  messages: InboundMessage[];
  nowIso: string;
}): InboundOutcomeRecorder => {
  const recorded = new Set<InboundMessageOutcome>();
  return {
    recordBeforeMark: async (messageOutcomes) => {
      if (messageOutcomes.length > 0)
        await persistInboundRecords({
          stateDirectoryPath: input.stateDirectoryPath,
          isWokenForMessage: immediateWakeRecordedFor(),
          messages: input.messages,
          outcomes: [...messageOutcomes],
          nowIso: input.nowIso,
        });
      for (const outcome of messageOutcomes) recorded.add(outcome);
    },
    unrecordedOutcomesOf: (outcomes) =>
      outcomes.filter((outcome) => !recorded.has(outcome)),
  };
};

const immediateWakeRecordedFor = (): ((
  issueUrl: string,
  messageId: string,
) => Promise<boolean>) => {
  const wakeLog = new FileSystemAgentCommentWakeLogRepository();
  return (issueUrl, messageId) =>
    wakeLog.hasWake({
      issueUrl,
      commentKey: messageWakeCommentKeyOf(messageId),
    });
};
const withoutAlreadyWokenEntries = async (
  entries: InboundWakePending[],
  isWokenForMessage:
    ((issueUrl: string, messageId: string) => Promise<boolean>) | undefined,
): Promise<InboundWakePending[]> => {
  if (isWokenForMessage === undefined) return entries;
  const kept: InboundWakePending[] = [];
  for (const entry of entries) {
    const messageId = entry.messageSource?.messageId;
    if (
      messageId !== undefined &&
      (await isWokenForMessage(entry.issueUrl, messageId))
    )
      continue;
    kept.push(entry);
  }
  return kept;
};
export const persistInboundRecords = async (input: {
  stateDirectoryPath: string;
  messages: InboundMessage[];
  outcomes: InboundMessageOutcome[];
  nowIso: string;
  mayAlreadyBeRecorded?: boolean;
  isWokenForMessage?: (issueUrl: string, messageId: string) => Promise<boolean>;
}): Promise<void> => {
  await withInboundStateDirectoryLock(input.stateDirectoryPath, async () => {
    const triageLogRepository = new NodeFileInboundTriageLogRepository(
      path.join(input.stateDirectoryPath, 'triage-log.json'),
    );
    const wakeStateRepository = new NodeFileInboundWakeStateRepository(
      path.join(input.stateDirectoryPath, 'wake-pending.json'),
    );
    let messages = input.messages;
    let outcomes = input.outcomes;
    if (input.mayAlreadyBeRecorded) {
      const existingMessageKeys = new Set(
        (await triageLogRepository.readAll()).map((record) =>
          inboundMessageKeyOf(record.message),
        ),
      );
      outcomes = outcomes.filter(
        (outcome) => !existingMessageKeys.has(outcome.messageKey),
      );
      const outcomeMessageKeys = new Set(
        outcomes.map((outcome) => outcome.messageKey),
      );
      messages = messages.filter((message) =>
        outcomeMessageKeys.has(inboundMessageKeyOf(message)),
      );
    }
    const triageRecords = inboundTriageRecordsOf({
      outcomes,
      messages,
      recordedAtIso: input.nowIso,
    });
    const wakeEntries = await withoutAlreadyWokenEntries(
      inboundWakePendingOf({
        outcomes,
        messages,
        recordedAtIso: input.nowIso,
      }),
      input.isWokenForMessage,
    );
    await wakeStateRepository.appendPending(wakeEntries);
    await triageLogRepository.append(triageRecords);
  });
};
const inboundStateDirectoryLocks = new Map<string, Promise<void>>();
const withInboundStateDirectoryLock = async <T>(
  stateDirectoryPath: string,
  action: () => Promise<T>,
): Promise<T> => {
  const previous = inboundStateDirectoryLocks.get(stateDirectoryPath);
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  inboundStateDirectoryLocks.set(stateDirectoryPath, current);
  if (previous) await previous;
  try {
    return await action();
  } finally {
    release();
    if (inboundStateDirectoryLocks.get(stateDirectoryPath) === current)
      inboundStateDirectoryLocks.delete(stateDirectoryPath);
  }
};
export const createServeIngestRecorder =
  (configFilePath: string) =>
  async (input: {
    outcomes: InboundMessageOutcome[];
    messages: InboundMessage[];
    nowIso: string;
    mayAlreadyBeRecorded?: boolean;
  }): Promise<void> => {
    const stateDirectoryPath =
      readInboundOperationsConfig(configFilePath).operations.stateDirectoryPath;
    await persistInboundRecords({
      stateDirectoryPath,
      isWokenForMessage: immediateWakeRecordedFor(),
      ...input,
    });
  };
const baselineIsoByChannelOf = (
  initialCursors: SlackCursorMap,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(initialCursors)
      .filter(([key]) => key !== SLACK_MENTIONS_CURSOR_KEY)
      .map(([channelId, ts]) => [
        channelId,
        new Date(Number(ts) * 1000).toISOString(),
      ]),
  );

const newTaskReservationRepositoryOf = (
  configFilePath: string,
  ingestStateFilePath: string,
): {
  filePath: string;
  repository: NodeFileInboundServeStateRepository;
} | null => {
  const document: unknown = YAML.parse(fs.readFileSync(configFilePath, 'utf8'));
  const section = isRecord(document)
    ? document.inboundMessageIngest
    : undefined;
  const serve =
    isRecord(section) &&
    isRecord(section.serve) &&
    typeof section.serve.stateFilePath === 'string'
      ? section.serve.stateFilePath
      : null;
  const filePath = serve ?? `${ingestStateFilePath}.new-task-reservations.json`;
  return {
    filePath,
    repository: new NodeFileInboundServeStateRepository(filePath),
  };
};
const recentNewTaskReservationsFromFile = (filePath: string): string[] => {
  const value: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const reservations = isRecord(value)
    ? value.recentNewTaskCreatedAtIso
    : undefined;
  if (
    !Array.isArray(reservations) ||
    !reservations.every(
      (reservation): reservation is string => typeof reservation === 'string',
    )
  )
    throw new Error('invalid serve state');
  return reservations;
};

export const runIngestSlackInboundMessages = async (
  options: {
    configFilePath: string;
    projectCode: string;
    dryRun: boolean;
    nowIso: string;
    tokenConfigFilePath?: string;
  },
  deps: {
    commandRunner: LocalCommandRunner;
    slackSource: InboundSlackSourceRepository;
    userSlackSource?: InboundUserSlackSourceRepository;
    nextActionRepository?: InboundNextActionRepository;
  },
): Promise<{
  entries: number;
  outcomes: InboundMessageOutcome[];
  intendedActions: string[];
  triageUsages: InboundTriageUsage[];
  channelFailures: { channelId: string; reason: string }[];
  baselineIsoByChannel: Record<string, string>;
}> => {
  const config = readInboundOperationsConfig(options.configFilePath);
  const { ingest } = projectOf(config, options.projectCode);
  if (config.operations.slack === null)
    throw new Error('Slack configuration is required');
  const cursors = new NodeFileInboundSlackCursorRepository(
    path.join(config.operations.stateDirectoryPath, 'slack-cursors.json'),
  );
  const polled = await new PollSlackInboundMessagesUseCase({
    slackSource: deps.slackSource,
    userSlackSource: deps.userSlackSource,
    cursorRepository: cursors,
  }).execute({
    nowIso: options.nowIso,
    botUserId: config.operations.slack.botUserId,
  });
  const intendedActions: string[] = [];
  const managerLogin = inboundAssigneeLoginOf(
    loadConfigFile(options.configFilePath).manager,
  );
  const taskReader = new GhCliInboundTaskRepository(
    deps.commandRunner,
    managerLogin,
  );
  const processedStateRepository = new NodeFileInboundProcessedStateRepository(
    config.ingest.stateFilePath,
  );
  const tasks = options.dryRun
    ? new DryRunInboundTaskRepository({ reader: taskReader, intendedActions })
    : taskReader;
  const reservation = newTaskReservationRepositoryOf(
    options.configFilePath,
    config.ingest.stateFilePath,
  );
  const reservationRepository = reservation?.repository ?? null;
  const reservationFilePath = reservation?.filePath;
  const persistReservations = reservationRepository !== null && !options.dryRun;
  const maximumNewTasks = ingest.maxNewTasksPer10Minutes ?? 5;
  let reservationState: string[];
  if (reservationRepository === null) {
    reservationState = [];
  } else if (options.dryRun) {
    reservationState =
      reservationFilePath === undefined || !fs.existsSync(reservationFilePath)
        ? []
        : recentNewTaskReservationsFromFile(reservationFilePath);
  } else {
    reservationState = reservationRepository.load().recentNewTaskCreatedAtIso;
  }
  const reservations: string[] = [];
  const reserveNewTask = (): boolean => {
    if (reservationRepository === null || !persistReservations) {
      const result = reserveNewTaskSlot(
        reservationState,
        options.nowIso,
        maximumNewTasks,
      );
      reservationState = result.reservations;
      if (result.reserved) reservations.push(options.nowIso);
      return result.reserved;
    }
    let reserved = false;
    const nextState = reservationRepository.update((current) => {
      const result = reserveNewTaskSlot(
        current.recentNewTaskCreatedAtIso,
        options.nowIso,
        maximumNewTasks,
      );
      reserved = result.reserved;
      return { recentNewTaskCreatedAtIso: result.reservations };
    });
    reservationState = nextState.recentNewTaskCreatedAtIso;
    if (reserved) reservations.push(options.nowIso);
    return reserved;
  };
  const releaseNewTaskReservation = (): void => {
    const reservationIso = reservations.pop();
    if (reservationIso === undefined) return;
    if (reservationRepository === null || !persistReservations) {
      reservationState = releaseNewTaskSlot(reservationState, reservationIso);
      return;
    }
    const nextState = reservationRepository.update((current) => ({
      recentNewTaskCreatedAtIso: releaseNewTaskSlot(
        current.recentNewTaskCreatedAtIso,
        reservationIso,
      ),
    }));
    reservationState = nextState.recentNewTaskCreatedAtIso;
  };
  const polledMessages = polled.entries.flatMap((entry) =>
    entry.message === null ? [] : [entry.message],
  );
  const outcomeRecorder = inboundOutcomeRecorderOf({
    stateDirectoryPath: config.operations.stateDirectoryPath,
    messages: polledMessages,
    nowIso: options.nowIso,
  });
  const inboundStatusWake = options.dryRun
    ? undefined
    : inboundStatusWakeUseCaseOf({
        projectUrl: projectOf(config, options.projectCode).operations
          .projectUrl,
        ownerSenderIds: config.ownerSenderIds,
        ownMailboxDomains: [
          (readInboundMailboxAddress(options.configFilePath) ?? '')
            .split('@')
            .at(-1) ?? '',
        ],
        stateDirectoryPath: config.operations.stateDirectoryPath,
        askWrittenByPerson: askWrittenByPersonFnOf({
          ingest: config.ingest,
          projectCode: options.projectCode,
          runner: deps.commandRunner,
          tokenListJsonPath: inboundTriageTokenListJsonPathOf(options),
        }),
      });
  if (inboundStatusWake !== undefined) {
    try {
      await inboundStatusWake.retryPending();
    } catch (error) {
      console.error(
        `runIngestSlackInboundMessages: retrying the pending Status moves failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const result = await new ProcessInboundMessagesUseCase({
    commentLock: new NodeFileInboundCommentLock(
      `${config.ingest.stateFilePath}.comment-locks`,
    ),
    ownMailboxAddresses: readInboundOwnMailboxAddresses(options.configFilePath),
    skippedMessageLog: options.dryRun
      ? new NoOpInboundWorkNeedGateSkippedMessageLog()
      : new NodeFileInboundWorkNeedGateSkippedMessageLog(
          config.ingest.stateFilePath,
        ),
    counterpartyKeyRules: config.ingest.counterpartyKeyRules,
    ...(inboundStatusWake === undefined ? {} : { inboundStatusWake }),
    triageRepository: new ClaudeCliInboundTriageRepository(
      deps.commandRunner,
      new OauthTokenSelectForTriage(inboundTriageTokenListJsonPathOf(options)),
    ),
    ...(config.ingest.workNeedGate === undefined
      ? {}
      : {
          workNeedGate: {
            repository: new ClaudeCliInboundWorkNeedGateRepository(
              deps.commandRunner,
              new OauthTokenSelectForTriage(
                inboundTriageTokenListJsonPathOf(options),
              ),
            ),
            config: config.ingest.workNeedGate,
            readDutiesText: () =>
              readInboundWorkNeedGateDutiesText(
                config.ingest.workNeedGate?.skillsDirectoryPath ?? '',
              ),
            decisionLog: options.dryRun
              ? new NoOpInboundWorkNeedGateDecisionLog()
              : new NodeFileInboundWorkNeedGateDecisionLog(
                  config.ingest.stateFilePath,
                ),
          },
        }),
    taskRepository: tasks,
    processedStateRepository: options.dryRun
      ? new ReadOnlyInboundProcessedStateRepository(processedStateRepository)
      : processedStateRepository,
    issueStatusRepository: issueStatusRepositoryOf(
      projectOf(config, options.projectCode).operations.projectUrl,
      inboundReadTokenSourceOf(options),
      createConsoleStatusChangeNotifier(loadConfigFile(options.configFilePath)),
    ),
    nextActionRepository:
      deps.nextActionRepository ??
      nextActionRepositoryOf(
        projectOf(config, options.projectCode).operations.projectUrl,
        inboundReadTokenSourceOf(options),
      ),
    ...(options.dryRun
      ? {}
      : {
          threadAnswerRepository: threadAnswerRepositoryOf(
            config.operations.stateDirectoryPath,
          ),
        }),
    ...(config.ownerReplyTaskBodyNote === null
      ? {}
      : { ownerReplyTask: { bodyNote: config.ownerReplyTaskBodyNote } }),
    threadIdOfRfcMessageId: async () => {
      throw new Error('RFC Message-ID thread lookup is unavailable');
    },
  }).execute({
    project: ingest,
    triageModel: config.ingest.triageModel,
    criteriaText: fs.readFileSync(ingest.criteriaFilePath, 'utf8'),
    messages: polledMessages,
    reserveNewTask,
    releaseNewTaskReservation,
    ownerSenderIds: config.ownerSenderIds,
    ...(options.dryRun
      ? {}
      : {
          onBeforeProcessedMark: (_messageKey, messageOutcomes) =>
            outcomeRecorder.recordBeforeMark(messageOutcomes),
        }),
  });
  if (!options.dryRun) {
    await persistInboundRecords({
      stateDirectoryPath: config.operations.stateDirectoryPath,
      isWokenForMessage: immediateWakeRecordedFor(),
      outcomes: outcomeRecorder.unrecordedOutcomesOf(result.outcomes),
      messages: polledMessages,
      nowIso: options.nowIso,
    });
    const outcomeKindByKey = new Map(
      result.outcomes.map((outcome) => [outcome.messageKey, outcome.outcome]),
    );
    await cursors.write(
      slackCursorsAfter({
        previous: polled.cursorsBefore,
        initial: polled.initialCursors,
        entries: polled.cursorEntries,
        isFullyProcessed: (message) => {
          const kind = outcomeKindByKey.get(inboundMessageKeyOf(message));
          return (
            kind === undefined ||
            (kind !== 'failed' &&
              kind !== 'unjudged' &&
              kind !== 'rateLimited' &&
              kind !== 'searchRateLimited')
          );
        },
      }),
    );
  }
  return {
    entries: polled.entries.length,
    outcomes: result.outcomes,
    intendedActions,
    triageUsages: result.triageUsages,
    channelFailures: polled.channelFailures,
    baselineIsoByChannel: baselineIsoByChannelOf(polled.initialCursors),
  };
};

export const askWrittenByPersonFnOf = (params: {
  ingest: {
    workNeedGate?: { model: string; skillsDirectoryPath?: string };
    projects: readonly { projectCode: string; criteriaFilePath: string }[];
  };
  projectCode: string;
  runner: LocalCommandRunner;
  tokenListJsonPath: string | null;
}): ((message: InboundMessage) => Promise<PersonToUsJudgement>) | undefined => {
  const gate = params.ingest.workNeedGate;
  const project = params.ingest.projects.find(
    (candidate) => candidate.projectCode === params.projectCode,
  );
  if (gate === undefined || project === undefined) return undefined;
  if (params.tokenListJsonPath === null) return undefined;
  const repository = new ClaudeCliInboundWorkNeedGateRepository(
    params.runner,
    new OauthTokenSelectForTriage(params.tokenListJsonPath),
  );
  return (message) =>
    askWrittenByPersonOf({
      repository,
      model: gate.model,
      dutiesText: readInboundWorkNeedGateDutiesText(
        gate.skillsDirectoryPath ?? '',
      ),
      criteriaText: fs.readFileSync(project.criteriaFilePath, 'utf8'),
      message,
    });
};

export const inboundStatusWakeUseCaseOf = (params: {
  projectUrl: string;
  readTokenSource?: ReadTokenSource;
  ownerSenderIds: readonly string[];
  ownMailboxDomains: readonly string[];
  stateDirectoryPath: string;
  askWrittenByPerson?: (
    message: InboundMessage,
  ) => Promise<PersonToUsJudgement>;
}): InboundMessageStatusWakeUseCase => {
  const repositories = inboundGithubRepositories(params.readTokenSource);
  let projectLoad: Promise<Project> | null = null;
  const projectOf = (): Promise<Project> => {
    projectLoad ??= (async () => {
      const projectId = await repositories.projectRepository.findProjectIdByUrl(
        params.projectUrl,
      );
      if (projectId === null)
        throw new Error(`project not found: ${params.projectUrl}`);
      const project =
        await repositories.projectRepository.getProject(projectId);
      if (project === null)
        throw new Error(`project could not be read: ${params.projectUrl}`);
      return project;
    })().catch((error: unknown) => {
      projectLoad = null;
      throw error;
    });
    return projectLoad;
  };
  return new InboundMessageStatusWakeUseCase({
    issueRepository: repositories.issueRepository,
    projectOf,
    ownerSenderIds: params.ownerSenderIds,
    ownMailboxDomains: params.ownMailboxDomains,
    wakeLog: new FileSystemAgentCommentWakeLogRepository(),
    pendingRepository: new FileSystemInboundStatusWakePendingRepository(
      path.join(params.stateDirectoryPath, 'status-wake-pending.json'),
    ),
    askWrittenByPerson: params.askWrittenByPerson,
  });
};
