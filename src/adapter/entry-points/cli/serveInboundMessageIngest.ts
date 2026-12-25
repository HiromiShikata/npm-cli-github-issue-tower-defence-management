import fs from 'fs';
import path from 'path';
import { google } from 'googleapis';
import YAML from 'yaml';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundMessage } from '../../../domain/entities/inboundMessage/InboundMessage';
import type { InboundMessageOutcome } from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import type { InboundTaskRepository } from '../../../domain/usecases/adapter-interfaces/InboundTaskRepository';
import type { InboundProcessedStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';
import type { InboundServeStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
import type { InboundPushSubscription } from '../../../domain/usecases/adapter-interfaces/InboundPushSubscription';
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
import { GooglePubSubInboundPushSubscription } from '../../repositories/GooglePubSubInboundPushSubscription';
import { NodeFileInboundProcessedStateRepository } from '../../repositories/NodeFileInboundProcessedStateRepository';
import { NodeFileInboundServeStateRepository } from '../../repositories/NodeFileInboundServeStateRepository';
import { NodeFileInboundPendingIngestRecordRepository } from '../../repositories/NodeFileInboundPendingIngestRecordRepository';
import { NodeFileInboundStageTimingWriter } from '../../repositories/NodeFileInboundStageTimingWriter';
import {
  createServeIngestRecorder,
  cycleSnapshotOf,
  inboundReadTokenSourceOf,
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
  cycleSnapshot?: {
    beginCycle(): void;
    endCycle(): void;
  };
};
export type ServeInboundMessageAdapterFactory = (input: {
  config: InboundServeConfig;
  configFilePath: string;
  processedStateFilePath: string;
  projectCode: string;
  runner: LocalCommandRunner;
  tokenConfigFilePath?: string;
  tokenListJsonPath: string | null;
}) => Promise<ServeAdapters>;
const dryTaskRepository = (
  logWriter: InboundLogWriter,
): InboundTaskRepository => ({
  searchOpenTasksMentioning: async () => [],
  searchOpenTasksMentioningAny: async () => [],
  searchOpenTasksRecordingConversation: async () => [],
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
  return {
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
    runner,
    tokenConfigFilePath: options.tokenConfigFilePath,
    tokenListJsonPath,
  });
  const stateRepository = options.dryRun
    ? dryServeStateRepository(adapters.clock)
    : adapters.stateRepository;
  const processUseCase = new ProcessInboundMessagesUseCase({
    triageRepository: adapters.triageRepository,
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
    sentMessagesOfThread: async (threadId) =>
      adapters.gmailApi.listSentMessagesInThread === undefined
        ? []
        : adapters.gmailApi.listSentMessagesInThread(threadId),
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
  const processMessages = {
    beginCycle: () => adapters.cycleSnapshot?.beginCycle(),
    endCycle: () => adapters.cycleSnapshot?.endCycle(),
    execute: (input: Parameters<ProcessInboundMessagesUseCase['execute']>[0]) =>
      processUseCase.execute({
        ...input,
        ownerSenderIds: adapters.ownerSenderIds ?? [],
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
    let releaseCapWait: () => void = () => undefined;
    const capWait = new Promise<void>((resolve) => {
      releaseCapWait = resolve;
    });
    activeNewTaskCapWait = capWait;
    try {
      await sleep(wait + CAP_EXPIRY_MARGIN_MILLISECONDS);
      releaseCapWait();
      await capWait;
    } finally {
      releaseCapWait();
      if (activeNewTaskCapWait === capWait) activeNewTaskCapWait = null;
    }
  };
  const waitForActiveNewTaskCap = async (): Promise<void> => {
    const capWait = activeNewTaskCapWait;
    if (capWait !== null) await capWait;
  };
  const inFlightPulls = new Set<Promise<void>>();
  const inFlightGmailPulls = new Set<Promise<void>>();
  const inFlightChatPulls = new Set<Promise<void>>();
  const inFlightBatches = new Set<Promise<void>>();
  const inFlightGmailBatches = new Set<Promise<void>>();
  const inFlightChatBatches = new Set<Promise<void>>();
  let stopped = false;
  const timers: NodeJS.Timeout[] = [];
  let fail: (error: unknown) => void = () => undefined;
  const fatal = new Promise<never>((_, reject) => {
    fail = reject;
  });
  type FailureHandler = {
    failure: (error: unknown, fromBatch: boolean) => number;
    reset: (successfulBatch: boolean) => void;
    hasBatchFailure: () => boolean;
  };
  const createFailureHandler = (
    label: string,
    source: 'gmail' | 'chat',
  ): FailureHandler => {
    let authFailures = 0;
    let batchFailurePending = false;
    return {
      failure: (error, fromBatch) => {
        const message = error instanceof Error ? error.message : String(error);
        adapters.logWriter.write(`inbound serve ${label} failed: ${message}`);
        const cause = inboundOperationCause(inboundOperationCause(error));
        serve.noteFailure(source, cause);
        if (fromBatch) batchFailurePending = true;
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
      },
      reset: (successfulBatch) => {
        if (successfulBatch || !batchFailurePending) {
          authFailures = 0;
          if (successfulBatch) batchFailurePending = false;
        }
      },
      hasBatchFailure: () => batchFailurePending,
    };
  };
  const failureHandlers = {
    gmail: createFailureHandler('Gmail pull', 'gmail'),
    chat: createFailureHandler('Chat pull', 'chat'),
  };
  const batchFailureWaits: Record<'gmail' | 'chat', Promise<void> | null> = {
    gmail: null,
    chat: null,
  };
  const track = (work: Promise<void>, inFlight: Set<Promise<void>>): void => {
    inFlight.add(work);
    void work.then(
      () => inFlight.delete(work),
      () => inFlight.delete(work),
    );
  };
  const waitForBatchSlot = async (
    inFlight: Set<Promise<void>>,
  ): Promise<void> => {
    while (inFlight.size >= MAX_IN_FLIGHT_SOURCE_BATCHES)
      await Promise.race([...inFlight]);
  };
  const acquirePullSlot = async (
    inFlight: Set<Promise<void>>,
  ): Promise<() => void> => {
    while (inFlight.size >= MAX_IN_FLIGHT_SOURCE_BATCHES)
      await Promise.race([...inFlight]);
    let release: () => void = () => undefined;
    const slot = new Promise<void>((resolve) => {
      release = resolve;
    });
    inFlight.add(slot);
    return () => {
      release();
      inFlight.delete(slot);
    };
  };
  const waitForBatchCompletionOrOverlap = async (
    batch: Promise<void>,
  ): Promise<void> => {
    const batchFinished = batch.then(
      () => true,
      () => true,
    );
    const finished = await Promise.race([
      batchFinished,
      new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
    ]);
    if (finished) await batch;
  };
  const skipEmptyBatchAfterFailure = async (
    source: 'gmail' | 'chat',
    deliveries: readonly unknown[],
  ): Promise<boolean> => {
    if (deliveries.length > 0) return false;
    const otherBatches =
      source === 'gmail' ? inFlightChatBatches : inFlightGmailBatches;
    if (otherBatches.size > 0) await Promise.all([...otherBatches]);
    const otherSource = source === 'gmail' ? 'chat' : 'gmail';
    return failureHandlers[otherSource].hasBatchFailure();
  };
  const handleBatchFailure = async (
    source: 'gmail' | 'chat',
    error: unknown,
  ): Promise<void> => {
    const wait = failureHandlers[source].failure(error, true);
    const failureWait = sleep(wait);
    batchFailureWaits[source] = failureWait;
    try {
      await failureWait;
    } finally {
      if (batchFailureWaits[source] === failureWait)
        batchFailureWaits[source] = null;
    }
  };
  const pullGmail = (): Promise<void> => {
    const work = (async (): Promise<void> => {
      const releasePullSlot = await acquirePullSlot(inFlightGmailPulls);
      let batchStarted = false;
      try {
        if (batchFailureWaits.gmail !== null) await batchFailureWaits.gmail;
        await waitForActiveNewTaskCap();
        const deliveries = await withInboundOperation(
          'Pub/Sub pull',
          null,
          () =>
            adapters.pushSubscription.pull(config.gmail.subscriptionName, 10),
        );
        if (
          !options.dryRun &&
          (await skipEmptyBatchAfterFailure('gmail', deliveries))
        )
          return;
        await waitForBatchSlot(inFlightGmailBatches);
        const batch = serve
          .handleGmailDeliveries(deliveries)
          .then(async () => {
            failureHandlers.gmail.reset(true);
            await waitForNewTaskCap();
          })
          .catch((error: unknown) => handleBatchFailure('gmail', error));
        track(batch, inFlightBatches);
        track(batch, inFlightGmailBatches);
        batchStarted = true;
        void batch.then(releasePullSlot, releasePullSlot);
        await waitForBatchCompletionOrOverlap(batch);
      } finally {
        if (!batchStarted) releasePullSlot();
      }
    })();
    track(work, inFlightPulls);
    return work;
  };
  const pullChat = (): Promise<void> => {
    const work = (async (): Promise<void> => {
      const releasePullSlot = await acquirePullSlot(inFlightChatPulls);
      let batchStarted = false;
      try {
        if (batchFailureWaits.chat !== null) await batchFailureWaits.chat;
        await waitForActiveNewTaskCap();
        const deliveries = await withInboundOperation(
          'Pub/Sub pull',
          null,
          () =>
            adapters.pushSubscription.pull(
              config.chat.subscriptionPullName,
              10,
            ),
        );
        if (
          !options.dryRun &&
          (await skipEmptyBatchAfterFailure('chat', deliveries))
        )
          return;
        await waitForBatchSlot(inFlightChatBatches);
        const batch = serve
          .handleChatDeliveries(deliveries)
          .then(async () => {
            failureHandlers.chat.reset(true);
            await waitForNewTaskCap();
          })
          .catch((error: unknown) => handleBatchFailure('chat', error));
        track(batch, inFlightBatches);
        track(batch, inFlightChatBatches);
        batchStarted = true;
        void batch.then(releasePullSlot, releasePullSlot);
        await waitForBatchCompletionOrOverlap(batch);
      } finally {
        if (!batchStarted) releasePullSlot();
      }
    })();
    track(work, inFlightPulls);
    return work;
  };
  if (options.dryRun) {
    await Promise.all([
      withTimeout(pullGmail(), DRY_RUN_PULL_TIMEOUT_MILLISECONDS),
      withTimeout(pullChat(), DRY_RUN_PULL_TIMEOUT_MILLISECONDS),
    ]);
    await Promise.all([...inFlightBatches]);
    await serve.sweepGmail();
    return;
  }
  await Promise.all([
    serve.checkStalls(),
    serve.renewGmailWatchIfNeeded(),
    serve.ensureChatSubscription(),
  ]);
  const guarded = (
    label: string,
    source: 'gmail' | 'chat' | null,
  ): ((operation: () => Promise<void>) => Promise<number | null>) => {
    const handler =
      source === null
        ? createFailureHandler(label, 'gmail')
        : failureHandlers[source];
    return async (operation) => {
      try {
        await operation();
        handler.reset(false);
        return null;
      } catch (error: unknown) {
        return handler.failure(error, false);
      }
    };
  };
  const pullLoop = async (
    label: string,
    source: 'gmail' | 'chat',
    pull: () => Promise<void>,
  ): Promise<void> => {
    const run = guarded(label, source);
    while (!stopped) {
      const retryWaitMilliseconds = await run(pull);
      if (retryWaitMilliseconds !== null) await sleep(retryWaitMilliseconds);
    }
  };
  const interval = (
    label: string,
    minutes: number,
    source: 'gmail' | 'chat' | null,
    operation: () => Promise<void>,
  ): void => {
    const run = guarded(label, source);
    timers.push(
      setInterval(
        () => {
          void run(operation);
        },
        minutes * 60 * 1000,
      ),
    );
  };
  void pullLoop('Gmail pull', 'gmail', pullGmail);
  void pullLoop('Chat pull', 'chat', pullChat);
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
