import { domainOfAddress } from '../../../domain/services/inboundMessage/inboundCandidateSearchTerms';
import fs from 'fs';
import path from 'path';
import { google } from 'googleapis';
import YAML from 'yaml';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundMessage } from '../../../domain/entities/inboundMessage/InboundMessage';
import type { PersonToUsJudgement } from '../../../domain/services/inboundMessage/inboundStatusWakeTrigger';
import type { InboundMessageOutcome } from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import type { InboundTaskRepository } from '../../../domain/usecases/adapter-interfaces/InboundTaskRepository';
import type { InboundProcessedStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';
import type { InboundServeStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
import type {
  InboundPushDelivery,
  InboundPushSubscription,
} from '../../../domain/usecases/adapter-interfaces/InboundPushSubscription';
import type { InboundGmailApi } from '../../../domain/usecases/adapter-interfaces/InboundGmailApi';
import type { InboundChatSubscriptionApi } from '../../../domain/usecases/adapter-interfaces/InboundChatSubscriptionApi';
import type { InboundStallIssueRepository } from '../../../domain/usecases/adapter-interfaces/InboundStallIssueRepository';
import type { InboundTriageRepository } from '../../../domain/usecases/adapter-interfaces/InboundTriageRepository';
import type { InboundLogWriter } from '../../../domain/usecases/adapter-interfaces/InboundLogWriter';
import type { Clock } from '../../../domain/usecases/adapter-interfaces/Clock';
import { parseInboundIngestConfig } from '../../../domain/services/inboundMessage/inboundIngestConfigParse';
import {
  parseInboundServeConfig,
  type InboundServeConfig,
} from '../../../domain/services/inboundMessage/inboundServeConfigParse';
import {
  isAuthFailure,
  MAX_CONSECUTIVE_AUTH_FAILURES,
} from '../../../domain/services/inboundMessage/inboundAuthFailure';
import {
  INBOUND_API_RATE_LIMIT_MINIMUM_WAIT_MILLISECONDS,
  isInboundApiRateLimit,
} from '../../../domain/services/inboundMessage/inboundApiRateLimit';
import { ProcessInboundMessagesUseCase } from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import { createInboundCriteriaTextLoader } from './inboundCriteriaTextLoader';
import { ServeInboundMessagesUseCase } from '../../../domain/usecases/ServeInboundMessagesUseCase';
import {
  inboundOperationCause,
  withInboundOperation,
} from '../../../domain/services/inboundMessage/inboundOperationError';
import { ClaudeCliInboundTriageRepository } from '../../repositories/ClaudeCliInboundTriageRepository';
import { ClaudeCliInboundWorkNeedGateRepository } from '../../repositories/ClaudeCliInboundWorkNeedGateRepository';
import { NodeFileInboundWorkNeedGateDecisionLog } from '../../repositories/NodeFileInboundWorkNeedGateDecisionLog';
import { NodeFileInboundWorkNeedGateSkippedMessageLog } from '../../repositories/NodeFileInboundWorkNeedGateSkippedMessageLog';
import {
  NoOpInboundWorkNeedGateDecisionLog,
  NoOpInboundWorkNeedGateSkippedMessageLog,
} from '../../repositories/NoOpInboundWorkNeedGateLogs';
import { readInboundWorkNeedGateDutiesText } from '../../repositories/NodeFileInboundWorkNeedGateDuties';
import { OauthTokenSelectForTriage } from '../../repositories/OauthTokenSelectForTriage';
import { resolveTokenListJsonPath } from '../handlers/OauthTokenSelectHandler';
import { loadConfigFile } from './projectConfig';
import { inboundAssigneeLoginOf } from './inboundAssigneeLogin';
import { GhCliInboundStallIssueRepository } from '../../repositories/GhCliInboundStallIssueRepository';
import { GhCliInboundTaskRepository } from '../../repositories/GhCliInboundTaskRepository';
import { GmailInboundApi } from '../../repositories/GmailInboundApi';
import { GoogleChatInboundSubscriptionApi } from '../../repositories/GoogleChatInboundSubscriptionApi';
import { GoogleChatSpaceApi } from '../../repositories/GoogleChatSpaceApi';
import { googleServiceAccountClient } from './googleServiceAccountClient';
import { GoogleCalendarDeclineSource } from './googleCalendarDeclineSource';
import { createNonOverlappingRun } from './createNonOverlappingRun';
import {
  calendarDeclineConversationIdPrefix,
  calendarDeclineKeyOf,
  calendarDeclineToInboundMessage,
  detectNewCalendarDeclines,
} from '../../../domain/services/inboundMessage/inboundCalendarDecline';
import { inboundMessageKeyOf } from '../../../domain/services/inboundMessage/inboundTaskComment';
import { GooglePubSubInboundPushSubscription } from '../../repositories/GooglePubSubInboundPushSubscription';
import { NodeFileInboundProcessedStateRepository } from '../../repositories/NodeFileInboundProcessedStateRepository';
import { NodeFileInboundServeStateRepository } from '../../repositories/NodeFileInboundServeStateRepository';
import { NodeFileInboundPendingIngestRecordRepository } from '../../repositories/NodeFileInboundPendingIngestRecordRepository';
import { NodeFileInboundStageTimingWriter } from '../../repositories/NodeFileInboundStageTimingWriter';
import {
  createServeIngestRecorder,
  cycleSnapshotOf,
  inboundReadTokenSourceOf,
  inboundWakeUseCasesOf,
  issueStatusRepositoryOf,
  nextActionRepositoryOf,
  projectOf,
  readInboundOperationsConfig,
  threadAnswerRepositoryOf,
} from './inboundOperations';
import type { InboundIssueStatusRepository } from '../../../domain/usecases/adapter-interfaces/InboundIssueStatusRepository';
import type { InboundNextActionRepository } from '../../../domain/usecases/adapter-interfaces/InboundNextActionRepository';
import type { InboundThreadAnswerRepository } from '../../../domain/usecases/adapter-interfaces/InboundThreadAnswerRepository';
import type { InboundChatSpaceRepository } from '../../../domain/usecases/adapter-interfaces/InboundChatSpaceRepository';
import type { InboundPendingIngestRecordRepository } from '../../../domain/usecases/adapter-interfaces/InboundPendingIngestRecordRepository';

export type ServeInboundMessageIngestOptions = {
  configFilePath: string;
  projectCode: string;
  dryRun: boolean;
  tokenConfigFilePath?: string;
};
type ServeAdapters = {
  pushSubscription: InboundPushSubscription;
  gmailApi: InboundGmailApi;
  chatSubscriptionApi: InboundChatSubscriptionApi;
  chatSpaceRepository?: InboundChatSpaceRepository;
  stateRepository: InboundServeStateRepository;
  stallIssueRepository: InboundStallIssueRepository;
  taskRepository: InboundTaskRepository;
  processedStateRepository: InboundProcessedStateRepository;
  triageRepository: InboundTriageRepository;
  clock: Clock;
  logWriter: InboundLogWriter;
  recordIngestResult: (input: {
    outcomes: InboundMessageOutcome[];
    messages: InboundMessage[];
    nowIso: string;
  }) => Promise<void>;
  pendingIngestRecordRepository: InboundPendingIngestRecordRepository;
  stageTimingWriter?: NodeFileInboundStageTimingWriter;
  sleep?: (milliseconds: number) => Promise<void>;
  issueStatusRepository?: InboundIssueStatusRepository;
  nextActionRepository?: InboundNextActionRepository;
  threadAnswerRepository?: InboundThreadAnswerRepository;
  ownerReplyTask?: { bodyNote: string };
  ownerSenderIds?: string[];
  calendarDeclineSource?: GoogleCalendarDeclineSource;
  cycleSnapshot?: {
    beginCycle(): void;
    endCycle(): void;
  };
  inboundStatusWake?: {
    run(params: {
      issueUrl: string;
      message: InboundMessage;
      personToUs: PersonToUsJudgement;
    }): Promise<unknown>;
    retryPending(): Promise<void>;
  };
  agentCommentWake?: { run(sinceIso: string): Promise<void> };
};
export type ServeInboundMessageAdapterFactory = (input: {
  config: InboundServeConfig;
  configFilePath: string;
  processedStateFilePath: string;
  projectCode: string;
  taskRepository: string;
  runner: LocalCommandRunner;
  tokenConfigFilePath?: string;
  tokenListJsonPath: string | null;
}) => Promise<ServeAdapters>;
const retryableMessageOutcomeNames: ReadonlyArray<
  InboundMessageOutcome['outcome']
> = ['failed', 'rateLimited', 'searchRateLimited', 'unjudged'];

const isMessagePersistable = (
  messageKey: string,
  outcomes: readonly InboundMessageOutcome[],
): boolean => {
  const ownOutcomes = outcomes.filter(
    (outcome) => outcome.messageKey === messageKey,
  );
  return (
    ownOutcomes.length > 0 &&
    ownOutcomes.every(
      (outcome) => !retryableMessageOutcomeNames.includes(outcome.outcome),
    )
  );
};

const dryTaskRepository = (
  logWriter: InboundLogWriter,
): InboundTaskRepository => ({
  searchOpenTasksMentioning: async () => [],
  listOpenBoardTasks: async () => [],
  searchOpenTasksMentioningAny: async () => [],
  searchOpenTasksRecordingConversation: async () => [],
  searchOpenTasksRecordingCounterpartyKeys: async () => [],
  searchOpenTasksMentioningSentMessages: async () => [],
  findTaskByExactTitleUpdatedSince: async () => null,
  commentOnTask: async (url) => logWriter.write(`would comment on ${url}`),
  createTask: async (input) => {
    logWriter.write(`would create task: ${input.title}`);
    return {
      issueUrl: `https://github.com/dry-run/issues/${input.title.length}`,
      title: input.title,
    };
  },
});
const dryProcessedStateRepository = (): InboundProcessedStateRepository => {
  const keys = new Set<string>();
  return {
    isProcessed: async (key) => keys.has(key),
    markProcessed: async (newKeys) => {
      newKeys.forEach((key) => keys.add(key));
    },
  };
};
const dryServeStateRepository = (clock: Clock): InboundServeStateRepository => {
  const state = {
    serviceStartedAtIso: clock.nowIso(),
    gmailHistoryId: null,
    gmailLastSuccessAtIso: null,
    gmailMessagesListedAtIso: null,
    chatLastSuccessAtIso: null,
    gmailWatchExpiresAtIso: null,
    chatSubscriptionName: null,
    chatSubscriptionExpiresAtIso: null,
    lastSweepAtIso: null,
    chatBaselineAtIso: null,
    recentNewTaskCreatedAtIso: [],
    gmailHistoryCursorObtainedAtIso: null,
    gmailPendingRetries: [],
    gmailPendingLabels: [],
  };
  return { load: () => state, update: () => state };
};
const userOAuthClient = (
  file: string,
): InstanceType<typeof google.auth.OAuth2> => {
  const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (
    !record(value) ||
    typeof value.client_id !== 'string' ||
    typeof value.client_secret !== 'string' ||
    typeof value.refresh_token !== 'string'
  )
    throw new Error(
      `user OAuth credential file must contain client_id, client_secret and refresh_token: ${file}`,
    );
  const client = new google.auth.OAuth2(value.client_id, value.client_secret);
  client.setCredentials({ refresh_token: value.refresh_token });
  return client;
};
const lazyChatSpaceRepository = (
  config: InboundServeConfig,
): InboundChatSpaceRepository | undefined => {
  if (
    config.chat.chatServiceAccountKeyFilePath === undefined ||
    config.chat.chatDelegatedUserEmail === undefined
  )
    return undefined;
  const keyFile = config.chat.chatServiceAccountKeyFilePath;
  const subject = config.chat.chatDelegatedUserEmail;
  let repository: InboundChatSpaceRepository | undefined;
  return {
    isDirectMessageSpace: async (spaceName) => {
      repository ??= new GoogleChatSpaceApi(
        google.chat({
          version: 'v1',
          auth: googleServiceAccountClient({
            chatServiceAccountKeyFilePath: keyFile,
            chatDelegatedUserEmail: subject,
          }),
        }),
      );
      return repository.isDirectMessageSpace(spaceName);
    },
  };
};
const defaultAdapters: ServeInboundMessageAdapterFactory = async ({
  taskRepository,
  config,
  configFilePath,
  processedStateFilePath,
  projectCode,
  runner,
  tokenConfigFilePath,
  tokenListJsonPath,
}) => {
  const operationsConfig = readInboundOperationsConfig(configFilePath);
  const readTokenSource = inboundReadTokenSourceOf({
    configFilePath,
    tokenConfigFilePath,
  });
  const gmailAuth = new google.auth.GoogleAuth({
    keyFile: config.gmail.serviceAccountKeyFilePath,
    scopes: ['https://mail.google.com/'],
    clientOptions: { subject: config.gmail.mailboxAddress },
  });
  const gmailWatchAuth = userOAuthClient(
    config.gmail.userOAuthCredentialsFilePath,
  );
  const chatAuth = userOAuthClient(config.chat.userOAuthCredentialsFilePath);
  const pubsubAuth = new google.auth.GoogleAuth({
    keyFile: config.gmail.serviceAccountKeyFilePath,
    scopes: ['https://www.googleapis.com/auth/pubsub'],
  });
  const managerLogin = inboundAssigneeLoginOf(
    loadConfigFile(configFilePath).manager,
  );
  const projectUrl = projectOf(operationsConfig, projectCode).operations
    .projectUrl;
  const cycleSnapshot = cycleSnapshotOf(projectUrl, readTokenSource);
  const wakeUseCases = inboundWakeUseCasesOf({
    projectUrl,
    taskRepository,
    readTokenSource,
    commandRunner: runner,
    ownerSenderIds: operationsConfig.ownerSenderIds ?? [],
    ownMailboxDomains: [config.gmail.mailboxAddress.split('@').at(-1) ?? ''],
    allowedIssueAuthors: authorsOf(
      loadConfigFile(configFilePath).allowedIssueAuthors,
    ),
  });
  return {
    inboundStatusWake: wakeUseCases.statusWake,
    agentCommentWake: wakeUseCases.agentCommentWake,
    pushSubscription: new GooglePubSubInboundPushSubscription(
      google.pubsub({ version: 'v1', auth: pubsubAuth }),
      pubsubAuth,
    ),
    gmailApi: new GmailInboundApi(
      google.gmail({ version: 'v1', auth: gmailAuth }),
      gmailAuth,
      google.gmail({ version: 'v1', auth: gmailWatchAuth }),
    ),
    chatSubscriptionApi: new GoogleChatInboundSubscriptionApi(
      google.workspaceevents({ version: 'v1', auth: chatAuth }),
      chatAuth,
    ),
    chatSpaceRepository: lazyChatSpaceRepository(config),
    stateRepository: new NodeFileInboundServeStateRepository(
      config.stateFilePath,
    ),
    stallIssueRepository: new GhCliInboundStallIssueRepository(
      runner,
      managerLogin,
    ),
    taskRepository: new GhCliInboundTaskRepository(runner, managerLogin),
    processedStateRepository: new NodeFileInboundProcessedStateRepository(
      processedStateFilePath,
    ),
    triageRepository: new ClaudeCliInboundTriageRepository(
      runner,
      new OauthTokenSelectForTriage(tokenListJsonPath),
    ),
    clock: { nowIso: () => new Date().toISOString() },
    logWriter: { write: (line: string) => process.stdout.write(`${line}\n`) },
    recordIngestResult: createServeIngestRecorder(configFilePath),
    pendingIngestRecordRepository:
      new NodeFileInboundPendingIngestRecordRepository(
        path.join(
          operationsConfig.operations.stateDirectoryPath,
          'ingest-record-retry.json',
        ),
      ),
    stageTimingWriter: new NodeFileInboundStageTimingWriter(
      path.join(
        operationsConfig.operations.stateDirectoryPath,
        'inbound-stage-timing.jsonl',
      ),
    ),
    issueStatusRepository: issueStatusRepositoryOf(projectUrl, readTokenSource),
    nextActionRepository: nextActionRepositoryOf(projectUrl, readTokenSource),
    threadAnswerRepository: threadAnswerRepositoryOf(
      operationsConfig.operations.stateDirectoryPath,
    ),
    ownerReplyTask:
      operationsConfig.ownerReplyTaskBodyNote === null
        ? undefined
        : { bodyNote: operationsConfig.ownerReplyTaskBodyNote },
    ownerSenderIds: operationsConfig.ownerSenderIds,
    cycleSnapshot,
    ...(config.calendarDecline === undefined
      ? {}
      : {
          calendarDeclineSource: new GoogleCalendarDeclineSource(
            config.calendarDecline,
          ),
        }),
  };
};
export const serveInboundMessageIngest = async (
  options: ServeInboundMessageIngestOptions,
  runner: LocalCommandRunner,
  factory: ServeInboundMessageAdapterFactory = defaultAdapters,
): Promise<void> => {
  const doc: unknown = YAML.parse(
    fs.readFileSync(options.configFilePath, 'utf8'),
  );
  if (!record(doc) || !record(doc.inboundMessageIngest))
    throw new Error('config file must have an inboundMessageIngest section');
  const configuredTokenListJsonPath = loadConfigFile(
    options.tokenConfigFilePath ?? options.configFilePath,
  ).claudeCodeOauthTokenListJsonPath;
  if (
    options.tokenConfigFilePath !== undefined &&
    configuredTokenListJsonPath === undefined
  )
    throw new Error(
      'token configuration must contain claudeCodeOauthTokenListJsonPath as a string',
    );
  const tokenListJsonPath =
    configuredTokenListJsonPath ?? resolveTokenListJsonPath(null);
  if (tokenListJsonPath === null)
    process.stderr.write(
      'inbound triage OAuth token source is not configured: provide --tokenConfigFilePath, claudeCodeOauthTokenListJsonPath in --configFilePath, or CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH; triage will fail until it is configured.\n',
    );
  const ingest = parseInboundIngestConfig(doc.inboundMessageIngest);
  const config = parseInboundServeConfig(doc.inboundMessageIngest.serve);
  const project = ingest.projects.find(
    (candidate) => candidate.projectCode === options.projectCode,
  );
  if (project === undefined)
    throw new Error(
      `projectCode ${options.projectCode} is not in inboundMessageIngest.projects`,
    );
  const criteriaText = fs.readFileSync(project.criteriaFilePath, 'utf8');
  const loadCriteriaText = createInboundCriteriaTextLoader({
    projectCode: project.projectCode,
    criteriaFilePath: project.criteriaFilePath,
    initialText: criteriaText,
    readCriteriaFile: (filePath) => fs.readFileSync(filePath, 'utf8'),
    logError: (message) => process.stderr.write(`${message}\n`),
  });
  const adapters = await factory({
    config,
    configFilePath: options.configFilePath,
    processedStateFilePath: ingest.stateFilePath,
    projectCode: options.projectCode,
    taskRepository: project.taskRepository,
    runner,
    tokenConfigFilePath: options.tokenConfigFilePath,
    tokenListJsonPath,
  });
  const stateRepository = options.dryRun
    ? dryServeStateRepository(adapters.clock)
    : adapters.stateRepository;
  const processUseCase = new ProcessInboundMessagesUseCase({
    inboundStatusWake: options.dryRun ? undefined : adapters.inboundStatusWake,
    counterpartyKeyRules: ingest.counterpartyKeyRules,
    triageRepository: adapters.triageRepository,
    ownMailboxDomains: [config.gmail.mailboxAddress.split('@').at(-1) ?? ''],
    ...(ingest.workNeedGate === undefined
      ? {}
      : {
          workNeedGate: {
            repository: new ClaudeCliInboundWorkNeedGateRepository(
              runner,
              new OauthTokenSelectForTriage(tokenListJsonPath),
            ),
            config: ingest.workNeedGate,
            readDutiesText: () =>
              readInboundWorkNeedGateDutiesText(
                ingest.workNeedGate?.skillsDirectoryPath ?? '',
              ),
            decisionLog: options.dryRun
              ? new NoOpInboundWorkNeedGateDecisionLog()
              : new NodeFileInboundWorkNeedGateDecisionLog(
                  ingest.stateFilePath,
                ),
            skippedMessageLog: options.dryRun
              ? new NoOpInboundWorkNeedGateSkippedMessageLog()
              : new NodeFileInboundWorkNeedGateSkippedMessageLog(
                  ingest.stateFilePath,
                ),
          },
        }),
    taskRepository: options.dryRun
      ? dryTaskRepository(adapters.logWriter)
      : adapters.taskRepository,
    processedStateRepository: options.dryRun
      ? dryProcessedStateRepository()
      : adapters.processedStateRepository,
    sentMessagesOfThread: async (threadId) => {
      if (threadId.startsWith(calendarDeclineConversationIdPrefix)) return [];
      return adapters.gmailApi.listSentMessagesInThread === undefined
        ? []
        : adapters.gmailApi.listSentMessagesInThread(threadId);
    },
    threadIdOfRfcMessageId: (id) =>
      adapters.gmailApi.findThreadIdByRfcMessageId(id),
    ...(adapters.issueStatusRepository === undefined
      ? {}
      : { issueStatusRepository: adapters.issueStatusRepository }),
    ...(adapters.nextActionRepository === undefined
      ? {}
      : { nextActionRepository: adapters.nextActionRepository }),
    ...(adapters.chatSpaceRepository === undefined
      ? {}
      : { chatSpaceRepository: adapters.chatSpaceRepository }),
    ...(options.dryRun || adapters.threadAnswerRepository === undefined
      ? {}
      : { threadAnswerRepository: adapters.threadAnswerRepository }),
    ...(adapters.ownerReplyTask === undefined
      ? {}
      : { ownerReplyTask: adapters.ownerReplyTask }),
    errorSink: (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      adapters.logWriter.write(`inbound ingest failed: ${message}`);
    },
  });
  const mailboxDomain = domainOfAddress(config.gmail.mailboxAddress);
  const processMessages = {
    beginCycle: () => adapters.cycleSnapshot?.beginCycle(),
    endCycle: () => adapters.cycleSnapshot?.endCycle(),
    execute: (input: Parameters<ProcessInboundMessagesUseCase['execute']>[0]) =>
      processUseCase.execute({
        ...input,
        ownerSenderIds: adapters.ownerSenderIds ?? [],
        ownDomains: mailboxDomain === null ? [] : [mailboxDomain],
      }),
  };
  const serve = new ServeInboundMessagesUseCase({
    processMessages,
    project,
    triageModel: ingest.triageModel,
    loadCriteriaText,
    config,
    pushSubscription: adapters.pushSubscription,
    gmailApi: adapters.gmailApi,
    chatSubscriptionApi: adapters.chatSubscriptionApi,
    stateRepository,
    stallIssueRepository: adapters.stallIssueRepository,
    logWriter: adapters.logWriter,
    clock: adapters.clock,
    dryRun: options.dryRun,
    recordIngestResult: adapters.recordIngestResult,
    pendingIngestRecordRepository: adapters.pendingIngestRecordRepository,
    stageTimingWriter: adapters.stageTimingWriter,
    triageAvailability: () => tokenListJsonPath !== null,
    ownerSenderIds: adapters.ownerSenderIds ?? [],
  });
  const sleep =
    adapters.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  let activeNewTaskCapWait: Promise<void> | null = null;
  const waitForNewTaskCap = async (): Promise<void> => {
    const wait = Math.min(
      serve.newTaskCapWaitMilliseconds(),
      NEW_TASK_CAP_RETRY_MILLISECONDS,
    );
    if (wait <= 0) return;
    const capWait = sleep(wait + CAP_EXPIRY_MARGIN_MILLISECONDS);
    activeNewTaskCapWait = capWait;
    try {
      await capWait;
    } finally {
      if (activeNewTaskCapWait === capWait) activeNewTaskCapWait = null;
    }
  };
  const inFlightPulls = new Set<Promise<void>>();
  const inFlightBatches = new Set<Promise<void>>();
  let stopped = false;
  const timers: NodeJS.Timeout[] = [];
  let fail: (error: unknown) => void = () => undefined;
  const fatal = new Promise<never>((_, reject) => {
    fail = reject;
  });
  type Guard = {
    failure: (error: unknown) => number;
    success: () => void;
    run: (operation: () => Promise<void>) => Promise<number | null>;
  };
  const guarded = (label: string, source: 'gmail' | 'chat' | null): Guard => {
    let authFailures = 0;
    const failure = (error: unknown): number => {
      const message = error instanceof Error ? error.message : String(error);
      adapters.logWriter.write(`inbound serve ${label} failed: ${message}`);
      const cause = inboundOperationCause(error);
      if (source !== null) serve.noteFailure(source, cause);
      authFailures = isAuthFailure(cause) ? authFailures + 1 : 0;
      if (authFailures >= MAX_CONSECUTIVE_AUTH_FAILURES)
        fail(
          new Error(
            `inbound serve ${label} stopped after ${authFailures} consecutive authentication failures: ${message}`,
          ),
        );
      return isInboundApiRateLimit(cause)
        ? INBOUND_API_RATE_LIMIT_MINIMUM_WAIT_MILLISECONDS
        : PULL_RETRY_MILLISECONDS;
    };
    const success = (): void => {
      authFailures = 0;
    };
    const run = async (
      operation: () => Promise<void>,
    ): Promise<number | null> => {
      try {
        await operation();
        success();
        return null;
      } catch (error: unknown) {
        return failure(error);
      }
    };
    return { failure, success, run };
  };
  const track = (work: Promise<void>, set: Set<Promise<void>>): void => {
    set.add(work);
    void work.then(
      () => set.delete(work),
      () => set.delete(work),
    );
  };
  type Source = 'gmail' | 'chat';
  const createPullLoop = (
    label: string,
    source: Source,
    pull: () => Promise<InboundPushDelivery[]>,
    handle: (
      deliveries: InboundPushDelivery[],
      pullTiming: { pullStartedAtIso: string; pullEndedAtIso: string },
    ) => Promise<void>,
  ): Promise<void> => {
    const guard = guarded(label, source);
    const batches = new Set<Promise<void>>();
    let pendingWait: number | null = null;
    const loop = async (): Promise<void> => {
      while (true) {
        if (!options.dryRun && stopped) return;
        while (batches.size >= MAX_IN_FLIGHT_SOURCE_BATCHES)
          await Promise.race([...batches]);
        if (pendingWait !== null) {
          await sleep(pendingWait);
          pendingWait = null;
        }
        const activeCapWait = activeNewTaskCapWait;
        if (activeCapWait !== null) await activeCapWait;
        let deliveries: InboundPushDelivery[];
        const pullStartedAtIso = new Date().toISOString();
        try {
          deliveries = await pull();
        } catch (error: unknown) {
          if (options.dryRun) throw error;
          await sleep(guard.failure(error));
          continue;
        }
        const pullEndedAtIso = new Date().toISOString();
        const batch = handle(deliveries, {
          pullStartedAtIso,
          pullEndedAtIso,
        })
          .then(() => {
            guard.success();
            return waitForNewTaskCap();
          })
          .catch((error: unknown) => {
            if (options.dryRun) throw error;
            pendingWait = guard.failure(error);
          });
        batches.add(batch);
        track(batch, inFlightBatches);
        void batch.then(
          () => batches.delete(batch),
          () => batches.delete(batch),
        );
        if (options.dryRun) await batch;
        if (options.dryRun) return;
      }
    };
    const work = loop();
    track(work, inFlightPulls);
    return work;
  };
  const pull = (subscription: string) =>
    withInboundOperation('Pub/Sub pull', null, () =>
      adapters.pushSubscription.pull(subscription, 10),
    );
  if (options.dryRun) {
    await Promise.all([
      withTimeout(
        createPullLoop(
          'Gmail pull',
          'gmail',
          () => pull(config.gmail.subscriptionName),
          (deliveries, pullTiming) =>
            serve.handleGmailDeliveries(deliveries, pullTiming),
        ),
        DRY_RUN_PULL_TIMEOUT_MILLISECONDS,
      ),
      withTimeout(
        createPullLoop(
          'Chat pull',
          'chat',
          () => pull(config.chat.subscriptionPullName),
          (deliveries, pullTiming) =>
            serve.handleChatDeliveries(deliveries, pullTiming),
        ),
        DRY_RUN_PULL_TIMEOUT_MILLISECONDS,
      ),
    ]);
    await serve.sweepGmail();
    return;
  }
  await Promise.all([
    serve.checkStalls(),
    serve.renewGmailWatchIfNeeded(),
    serve.ensureChatSubscription(),
  ]);
  const interval = (
    label: string,
    minutes: number,
    source: 'gmail' | 'chat' | null,
    operation: () => Promise<void>,
  ): void => {
    const run = guarded(label, source).run;
    timers.push(
      setInterval(
        () => {
          void run(operation);
        },
        minutes * 60 * 1000,
      ),
    );
  };
  const pollCalendarDeclines = async (): Promise<void> => {
    const calendarConfig = config.calendarDecline;
    const source = adapters.calendarDeclineSource;
    if (calendarConfig === undefined || source === undefined) return;
    const nowIso = adapters.clock.nowIso();
    const events = await source.listUpcomingEvents({
      nowIso,
      lookAheadDays: calendarConfig.lookAheadDays,
    });
    const statePath = calendarConfig.stateFilePath;
    let seenKeys: Set<string>;
    let firstRun = false;
    try {
      const state: unknown = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (
        !record(state) ||
        state.version !== 1 ||
        !Array.isArray(state.seenKeys)
      )
        throw new Error(`invalid calendar decline state file: ${statePath}`);
      seenKeys = new Set(
        state.seenKeys.filter((key): key is string => typeof key === 'string'),
      );
    } catch (error: unknown) {
      const code =
        error instanceof Error && 'code' in error ? error.code : undefined;
      if (code !== 'ENOENT') throw error;
      seenKeys = new Set();
      firstRun = true;
    }
    const detected = detectNewCalendarDeclines({
      events,
      ownerAddress: calendarConfig.ownerAddress,
      internalDomains: calendarConfig.internalDomains,
      seenKeys,
      nowIso,
    });
    const writeState = (keys: string[]): void => {
      const temporaryPath = `${statePath}.${process.pid}.tmp`;
      fs.writeFileSync(
        temporaryPath,
        `${JSON.stringify({ version: 1, seenKeys: keys }, null, 2)}\n`,
        'utf8',
      );
      fs.renameSync(temporaryPath, statePath);
    };
    if (firstRun) {
      writeState(detected.keys);
      return;
    }
    const unsettledKeys = new Set<string>();
    if (detected.declines.length > 0) {
      const declines = detected.declines.map((decline) => ({
        stateKey: calendarDeclineKeyOf(decline.eventId, decline.attendeeEmail),
        message: calendarDeclineToInboundMessage(decline, nowIso),
      }));
      const messages = declines.map((entry) => entry.message);
      const result = await processMessages.execute({
        project,
        triageModel: ingest.triageModel,
        criteriaText: loadCriteriaText(),
        messages,
        reserveNewTask: () => true,
      });
      await adapters.recordIngestResult({
        outcomes: result.outcomes,
        messages,
        nowIso,
      });
      for (const { stateKey, message } of declines) {
        if (
          !isMessagePersistable(inboundMessageKeyOf(message), result.outcomes)
        )
          unsettledKeys.add(stateKey);
      }
    }
    writeState(
      [...new Set([...seenKeys, ...detected.keys])].filter(
        (key) => !unsettledKeys.has(key),
      ),
    );
  };
  void createPullLoop(
    'Gmail pull',
    'gmail',
    () => pull(config.gmail.subscriptionName),
    (deliveries, pullTiming) =>
      serve.handleGmailDeliveries(deliveries, pullTiming),
  );
  void createPullLoop(
    'Chat pull',
    'chat',
    () => pull(config.chat.subscriptionPullName),
    (deliveries, pullTiming) =>
      serve.handleChatDeliveries(deliveries, pullTiming),
  );
  interval('Gmail sweep', config.sweepIntervalMinutes, 'gmail', () =>
    serve.sweepGmail(),
  );
  interval('stall check', 1, null, () => serve.checkStalls());
  interval('Gmail watch renewal', 60, null, () =>
    serve.renewGmailWatchIfNeeded(),
  );
  interval('Chat subscription renewal', 10, null, () =>
    serve.ensureChatSubscription(),
  );
  if (adapters.inboundStatusWake !== undefined) {
    const statusWake = adapters.inboundStatusWake;
    interval(
      'Pending Awaiting Workspace move retry',
      AGENT_COMMENT_WAKE_INTERVAL_MINUTES,
      null,
      createNonOverlappingRun(() => statusWake.retryPending()),
    );
  }
  if (adapters.agentCommentWake !== undefined) {
    const wake = adapters.agentCommentWake;
    let watermarkMs = Date.now() - AGENT_COMMENT_WAKE_LOOKBACK_MILLISECONDS;
    interval(
      'Agent comment wake check',
      AGENT_COMMENT_WAKE_INTERVAL_MINUTES,
      null,
      createNonOverlappingRun(async () => {
        const startedMs = Date.now();
        await wake.run(
          new Date(
            watermarkMs - AGENT_COMMENT_WAKE_OVERLAP_MILLISECONDS,
          ).toISOString(),
        );
        watermarkMs = startedMs;
      }),
    );
  }
  if (config.calendarDecline !== undefined)
    interval(
      'Calendar decline poll',
      config.calendarDecline.pollIntervalMinutes,
      null,
      createNonOverlappingRun(pollCalendarDeclines),
    );
  try {
    await fatal;
  } finally {
    stopped = true;
    timers.forEach((timer) => clearInterval(timer));
    await Promise.allSettled([...inFlightPulls]);
    await Promise.allSettled([...inFlightBatches]);
  }
};
const PULL_RETRY_MILLISECONDS = 5000;
const AGENT_COMMENT_WAKE_INTERVAL_MINUTES = 0.5;
const AGENT_COMMENT_WAKE_OVERLAP_MILLISECONDS = 60 * 1000;
const AGENT_COMMENT_WAKE_LOOKBACK_MILLISECONDS = 5 * 60 * 1000;
const authorsOf = (value: string | undefined): string[] | null =>
  value === undefined
    ? null
    : value
        .split(',')
        .map((author) => author.trim())
        .filter((author) => author !== '');
const CAP_EXPIRY_MARGIN_MILLISECONDS = 1000;
const MAX_IN_FLIGHT_SOURCE_BATCHES = 2;
const NEW_TASK_CAP_RETRY_MILLISECONDS = 60000;
const DRY_RUN_PULL_TIMEOUT_MILLISECONDS = 20000;
const withTimeout = async (
  work: Promise<void>,
  milliseconds: number,
): Promise<void> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
