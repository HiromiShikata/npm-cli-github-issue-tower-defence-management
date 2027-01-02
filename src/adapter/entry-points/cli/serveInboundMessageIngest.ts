import { domainOfAddress } from '../../../domain/services/inboundMessage/inboundCandidateSearchTerms';
import fs from 'fs';
import path from 'path';
import type { google as GoogleApis } from 'googleapis';
import YAML from 'yaml';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundMessage } from '../../../domain/entities/inboundMessage/InboundMessage';
import type { PersonToUsJudgement } from '../../../domain/services/inboundMessage/inboundStatusWakeTrigger';
import type { InboundTaskRepository } from '../../../domain/usecases/adapter-interfaces/InboundTaskRepository';
import type { InboundMessageOutcome } from '../../../domain/usecases/ProcessInboundMessagesUseCase';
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
  inboundOwnMailboxAddressesOf,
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
import { createNonOverlappingRun } from './createNonOverlappingRun';
import { GooglePubSubInboundPushSubscription } from '../../repositories/GooglePubSubInboundPushSubscription';
import { NodeFileInboundProcessedStateRepository } from '../../repositories/NodeFileInboundProcessedStateRepository';
import { NodeFileInboundServeStateRepository } from '../../repositories/NodeFileInboundServeStateRepository';
import { NodeFileInboundPendingIngestRecordRepository } from '../../repositories/NodeFileInboundPendingIngestRecordRepository';
import { calendarDeclineConversationIdPrefix } from '../../../domain/services/inboundMessage/inboundCalendarDecline';
import { NodeFileInboundStageTimingWriter } from '../../repositories/NodeFileInboundStageTimingWriter';
import {
  createServeIngestRecorder,
  cycleSnapshotOf,
  inboundReadTokenSourceOf,
  inboundStatusWakeUseCaseOf,
  askWrittenByPersonFnOf,
  issueStatusRepositoryOf,
  nextActionRepositoryOf,
  projectOf,
  readInboundOperationsConfig,
  threadAnswerRepositoryOf,
} from './inboundOperations';
import { createConsoleStatusChangeNotifier } from '../../repositories/HttpConsoleStatusChangeNotifier';
import type { InboundIssueStatusRepository } from '../../../domain/usecases/adapter-interfaces/InboundIssueStatusRepository';
import type { InboundNextActionRepository } from '../../../domain/usecases/adapter-interfaces/InboundNextActionRepository';
import type { InboundThreadAnswerRepository } from '../../../domain/usecases/adapter-interfaces/InboundThreadAnswerRepository';
import type { InboundChatSpaceRepository } from '../../../domain/usecases/adapter-interfaces/InboundChatSpaceRepository';
import type { InboundPendingIngestRecordRepository } from '../../../domain/usecases/adapter-interfaces/InboundPendingIngestRecordRepository';
import { NodeFileInboundCommentLock } from '../../repositories/NodeFileInboundCommentLock';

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
  inboundStatusWake?: {
    run(params: {
      issueUrl: string;
      message: InboundMessage;
      personToUs: PersonToUsJudgement;
      commentedAt: Date;
    }): Promise<unknown>;
    retryPending(): Promise<void>;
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
  askWrittenByPerson?: (
    message: InboundMessage,
  ) => Promise<PersonToUsJudgement>;
}) => Promise<ServeAdapters>;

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
const userOAuthClient = async (
  file: string,
): Promise<InstanceType<typeof GoogleApis.auth.OAuth2>> => {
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
  const { google } = await import('googleapis');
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
      repository ??= await (async () => {
        const { google } = await import('googleapis');
        return new GoogleChatSpaceApi(
          google.chat({
            version: 'v1',
            auth: googleServiceAccountClient(
              {
                chatServiceAccountKeyFilePath: keyFile,
                chatDelegatedUserEmail: subject,
              },
              (options) => new google.auth.JWT(options),
            ),
          }),
        );
      })();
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
  askWrittenByPerson,
}) => {
  const operationsConfig = readInboundOperationsConfig(configFilePath);
  const readTokenSource = inboundReadTokenSourceOf({
    configFilePath,
    tokenConfigFilePath,
  });
  const { google } = await import('googleapis');
  const gmailAuth = new google.auth.GoogleAuth({
    keyFile: config.gmail.serviceAccountKeyFilePath,
    scopes: ['https://mail.google.com/'],
    clientOptions: { subject: config.gmail.mailboxAddress },
  });
  const gmailWatchAuth = await userOAuthClient(
    config.gmail.userOAuthCredentialsFilePath,
  );
  const chatAuth = await userOAuthClient(
    config.chat.userOAuthCredentialsFilePath,
  );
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
  const inboundStatusWake = inboundStatusWakeUseCaseOf({
    projectUrl,
    readTokenSource,
    ownerSenderIds: operationsConfig.ownerSenderIds ?? [],
    ownMailboxDomains: [config.gmail.mailboxAddress.split('@').at(-1) ?? ''],
    stateDirectoryPath: operationsConfig.operations.stateDirectoryPath,
    askWrittenByPerson,
  });
  return {
    inboundStatusWake,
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
    issueStatusRepository: issueStatusRepositoryOf(
      projectUrl,
      readTokenSource,
      createConsoleStatusChangeNotifier(loadConfigFile(configFilePath)),
    ),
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
    askWrittenByPerson: askWrittenByPersonFnOf({
      ingest,
      projectCode: options.projectCode,
      runner,
      tokenListJsonPath,
    }),
  });
  const stateRepository = options.dryRun
    ? dryServeStateRepository(adapters.clock)
    : adapters.stateRepository;
  const processUseCase = new ProcessInboundMessagesUseCase({
    commentLock: new NodeFileInboundCommentLock(
      `${ingest.stateFilePath}.comment-locks`,
    ),
    ownMailboxAddresses: inboundOwnMailboxAddressesOf(config.gmail),
    inboundStatusWake: options.dryRun ? undefined : adapters.inboundStatusWake,
    skippedMessageLog: options.dryRun
      ? new NoOpInboundWorkNeedGateSkippedMessageLog()
      : new NodeFileInboundWorkNeedGateSkippedMessageLog(ingest.stateFilePath),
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
    isProcessed: (messageKey: string) => processUseCase.isProcessed(messageKey),
    finishRateLimitedMessage: (
      input: Parameters<
        ProcessInboundMessagesUseCase['finishRateLimitedMessage']
      >[0],
    ) => processUseCase.finishRateLimitedMessage(input),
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
  let drainingNewTaskCap = false;
  let newTaskCapDrain: Promise<void> = Promise.resolve();
  let signalStop: () => void = () => undefined;
  const stopRequested = new Promise<void>((resolve) => {
    signalStop = resolve;
  });
  const drainNewTaskCapWaiting = (): void => {
    if (options.dryRun || drainingNewTaskCap) return;
    drainingNewTaskCap = true;
    newTaskCapDrain = (async () => {
      for (;;) {
        const wait = await serve.drainNewTaskCapWaiting();
        if (wait <= 0) return;
        await Promise.race([
          sleep(
            Math.min(wait, NEW_TASK_CAP_RETRY_MILLISECONDS) +
              CAP_EXPIRY_MARGIN_MILLISECONDS,
          ),
          stopRequested,
        ]);
        if (stopped) return;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    })()
      .catch((error: unknown) => {
        adapters.logWriter.write(
          `inbound serve new-task cap drain failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        drainingNewTaskCap = false;
      });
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
            drainNewTaskCapWaiting();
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
  drainNewTaskCapWaiting();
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
  interval('Gmail sweep', config.sweepIntervalMinutes, 'gmail', async () => {
    await serve.sweepGmail();
    drainNewTaskCapWaiting();
  });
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
      INBOUND_STATUS_WAKE_RETRY_INTERVAL_MINUTES,
      null,
      createNonOverlappingRun(() => statusWake.retryPending()),
    );
  }
  try {
    await fatal;
  } finally {
    stopped = true;
    signalStop();
    timers.forEach((timer) => clearInterval(timer));
    await Promise.allSettled([...inFlightPulls]);
    await Promise.allSettled([...inFlightBatches]);
    await newTaskCapDrain;
  }
};
const PULL_RETRY_MILLISECONDS = 5000;
const NEW_TASK_CAP_RETRY_MILLISECONDS = 60000;
const INBOUND_STATUS_WAKE_RETRY_INTERVAL_MINUTES = 0.5;
const CAP_EXPIRY_MARGIN_MILLISECONDS = 1000;
const MAX_IN_FLIGHT_SOURCE_BATCHES = 2;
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
