import type {
  CandidateTask,
  InboundMessage,
  InboundTaskCommentLookupFailure,
  InboundTriageJudgement,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import {
  eligibleCandidatesOf,
  findSingleThreadMatchedTask,
  inboundCandidateTaskIsLinkedToMessage,
  inboundCandidateTasksWithKeysOf,
  isThreadMatchWithDifferentPlatformIdentifiers,
  mergeCandidateTasks,
} from '../services/inboundMessage/inboundCandidateTaskMatch';
import {
  inboundMessageSkipReason,
  isSkippedInboundMessage,
  type InboundSkipReason,
} from '../services/inboundMessage/inboundMessageSkip';
import { spaceNameOfThreadName } from '../services/inboundMessage/inboundThreadKey';
import {
  inboundSameConversationKeyOf,
  inboundSameConversationTaskOf,
} from '../services/inboundMessage/inboundSameConversation';
import { inboundSameItemKeysOf } from '../services/inboundMessage/inboundSameItem';
import { excludingRuleFixTasks } from '../services/inboundMessage/inboundRuleFixTaskExclusion';
import { isCalendarNotificationInboundMessage } from '../services/inboundMessage/inboundCalendarNotification';
import {
  isDeliveryFailureInboundMessage,
  originalMessageIdOfDeliveryFailure,
} from '../services/inboundMessage/inboundDeliveryFailure';
import { lacksThreadReplyHeaderInboundMessage } from '../services/inboundMessage/inboundThreadReplyHeader';
import {
  inboundMessageKeyOf,
  inboundNewTaskBodyOf,
  inboundNewTaskTitleOf,
  inboundTaskCommentBodyOf,
  inboundTaskCommentHeaderOf,
} from '../services/inboundMessage/inboundTaskComment';
import { withForwardedSmsOrigin } from '../services/inboundMessage/inboundForwardedSms';
import { newTaskLabelNamesOf } from '../services/inboundMessage/inboundNewTaskLabelNames';
import {
  buildInboundTriagePrompt,
  chunkInboundItems,
  INBOUND_TRIAGE_BATCH_MAX_MESSAGES,
  INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE,
  parseInboundTriageOutput,
  type InboundTriageBatchItem,
} from '../services/inboundMessage/inboundTriage';
import { InboundSearchRateLimitError } from '../services/inboundMessage/inboundSearchRateLimit';
import {
  callerPhoneNumberSearchTermOf,
  caseNumberSearchTermsOf,
  isNotificationPlatformSenderOf,
  isOwnDomainSenderOf,
  candidateSearchTermsOf,
  counterpartyDomainSearchTermOf,
  firstPhoneNumberOf,
  isCallNoticeInboundMessage,
  platformIdentifierTermsOf,
  namedSubjectCounterpartyTermsOf,
  senderFollowUpSearchTermsOf,
  subjectPlatformIdentifierTermsOf,
  trackerKeyOf,
} from '../services/inboundMessage/inboundCandidateSearchTerms';
import {
  buildInboundDistinctiveNamesPrompt,
  parseInboundDistinctiveNames,
} from '../services/inboundMessage/inboundDistinctiveNames';
import {
  buildInboundCompanyReadingPrompt,
  buildInboundCompanyNameShortlistPrompt,
  companyReadingKeyOf,
  corporateNameCoreOf,
  corporateNameCoresInTextOf,
  corporateNamesInTextOf,
  parseInboundCompanyNameShortlist,
  parseInboundCompanyReadings,
} from '../services/inboundMessage/inboundCompanyReading';
import { meetingNameOfInboundMessage } from '../services/inboundMessage/inboundMeetingNotes';
import {
  buildInboundMatterContinuationPrompt,
  parseInboundMatterContinuationOutput,
} from '../services/inboundMessage/inboundMatterContinuation';
import {
  buildInboundSentRecordPartyPrompt,
  parseInboundSentRecordPartyOutput,
} from '../services/inboundMessage/inboundSentRecordParty';
import {
  isCandidateForInboundOccurrenceDate,
  isConversationCandidateForInboundOccurrenceDate,
  occurrenceDateInSubjectOf,
} from '../services/inboundMessage/inboundOccurrenceDate';
import { isInboundDigestIssueTitle } from '../services/inboundMessage/inboundDigestIssue';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundCommentLock } from './adapter-interfaces/InboundCommentLock';
import type {
  InboundTaskRepository,
  InboundTaskSearchScope,
} from './adapter-interfaces/InboundTaskRepository';
import type { SentMessage } from '../services/inboundMessage/inboundSentMessageOwner';
import type {
  InboundTriageRepository,
  InboundTriageRunResult,
} from './adapter-interfaces/InboundTriageRepository';
import type { InboundWorkNeedGateConfig } from '../entities/inboundMessage/InboundWorkNeedGateConfig';
import type { PersonToUsJudgement } from '../services/inboundMessage/inboundStatusWakeTrigger';
import type { InboundWorkNeedGateRepository } from './adapter-interfaces/InboundWorkNeedGateRepository';
import type {
  InboundWorkNeedGateDecisionLog,
  InboundWorkNeedGateSkippedMessageLog,
} from './adapter-interfaces/InboundWorkNeedGateDecisionLog';
import {
  buildInboundWorkNeedGateSystemPrompt,
  buildInboundWorkNeedGateUserPrompt,
  parseInboundWorkNeedGateReply,
  personToUsJudgementOf,
  type InboundWorkNeedGateJudgement,
} from '../services/inboundMessage/inboundWorkNeedGate';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundNextActionRepository } from './adapter-interfaces/InboundNextActionRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import {
  InboundChatSpaceLookupError,
  type InboundChatSpaceRepository,
} from './adapter-interfaces/InboundChatSpaceRepository';
import { inboundThreadAnswerOf } from '../services/inboundMessage/inboundThreadAnswer';
import { chatSpaceRecordedInTaskBody } from '../services/inboundMessage/inboundChatSpaceRecord';
import {
  inboundIssueRepositoryOf,
  inboundOwnerReplyMarkerOf,
  inboundOwnerReplyTaskBodyOf,
  inboundOwnerReplyTaskOf,
  isInboundOwnerHeldStatus,
} from '../services/inboundMessage/inboundOwnerReplyTask';
import {
  counterpartyKeysOfInboundMessage,
  counterpartyKeysInRecordText,
  isAutomaticSenderAddress,
  isRelayedSenderMessage,
  isInboundTaskTextMentioningCounterparty,
  counterpartyRecordCandidatesOf,
  counterpartyRecordOwnerIssueUrls,
  isBulkSenderMessage,
  isRoleSenderAddress,
  type CounterpartyRecordTask,
} from '../services/inboundMessage/inboundCounterpartyKey';
import {
  EMPTY_INBOUND_COUNTERPARTY_KEY_RULES,
  type InboundCounterpartyKeyRules,
} from '../entities/inboundMessage/InboundCounterpartyKeyRules';
import { judgementWithWorkNeed } from './inboundWorkNeedJudgement';

type InboundMessageLock = {
  release: () => void;
  contended: boolean;
};

const inboundMessageLocks = new WeakMap<
  InboundProcessedStateRepository,
  Map<string, Promise<void>>
>();
const inboundMatterLocks = new WeakMap<
  InboundProcessedStateRepository,
  Map<string, Promise<void>>
>();

const acquireInboundMessageLock = async (
  processedStateRepository: InboundProcessedStateRepository,
  messageKey: string,
): Promise<InboundMessageLock> => {
  let locks = inboundMessageLocks.get(processedStateRepository);
  if (locks === undefined) {
    locks = new Map();
    inboundMessageLocks.set(processedStateRepository, locks);
  }
  const previousLock = locks.get(messageKey);
  const previous = previousLock ?? Promise.resolve();
  let releaseCurrent: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const queued = previous.then(() => current);
  locks.set(messageKey, queued);
  await previous;
  return {
    contended: previousLock !== undefined,
    release: () => {
      releaseCurrent();
      if (locks?.get(messageKey) === queued) locks.delete(messageKey);
    },
  };
};

const acquireInboundMatterLock = async (
  processedStateRepository: InboundProcessedStateRepository,
  matterKey: string,
): Promise<InboundMessageLock> => {
  let locks = inboundMatterLocks.get(processedStateRepository);
  if (locks === undefined) {
    locks = new Map();
    inboundMatterLocks.set(processedStateRepository, locks);
  }
  const previousLock = locks.get(matterKey);
  let releaseCurrent: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const previous = previousLock ?? Promise.resolve();
  const queued = previous.then(() => current);
  locks.set(matterKey, queued);
  await previous;
  return {
    contended: previousLock !== undefined,
    release: () => {
      releaseCurrent();
      if (locks?.get(matterKey) === queued) locks.delete(matterKey);
    },
  };
};

export type InboundOutcomeBody =
  | { outcome: 'skipped'; reason: InboundSkipReason }
  | { outcome: 'calendarNotificationExcluded' }
  | { outcome: 'recordedWithoutDestination' }
  | { outcome: 'recordedToDigest'; issueUrl: string }
  | { outcome: 'recorded'; issueUrl: string }
  | { outcome: 'actionOnExistingTask'; issueUrl: string }
  | { outcome: 'taskCreated'; issueUrl: string }
  | {
      outcome: 'threadMatchedWoken';
      issueUrl: string;
      createdTask: boolean;
      sentRecordFanout?: true;
    }
  | {
      outcome: 'threadMatchedNotWoken';
      issueUrl: string;
      category: 'record' | 'ignore';
    }
  | {
      outcome: 'ownerReplyTaskRouted';
      issueUrl: string;
      ownerReplyIssueUrl: string;
      createdOwnerReplyTask: boolean;
    }
  | { outcome: 'rateLimited' }
  | {
      outcome: 'searchRateLimited';
      reason: string;
      resetAtEpochSeconds: number | null;
    }
  | { outcome: 'ignored' }
  | { outcome: 'consumedByAgent' }
  | { outcome: 'dmarcAggregateAllPass' }
  | { outcome: 'unjudged'; reason: string }
  | { outcome: 'failed'; reason: string };

export type InboundMessageOutcome = InboundOutcomeBody & {
  messageKey: string;
  writtenByPerson?: boolean;
  triageCategoryBeforeWorkNeed?: 'ignore' | 'record';
};

export type InboundTriageUsage = { inputTokens: number; outputTokens: number };

export type InboundOutcomeBatch = {
  messages: InboundMessage[];
  outcomes: InboundMessageOutcome[];
  triageUsages: InboundTriageUsage[];
};

export type ProcessInboundMessagesResult = {
  outcomes: InboundMessageOutcome[];
  triageUsages: InboundTriageUsage[];
};

export type ProcessInboundMessagesDependencies = {
  triageRepository: InboundTriageRepository;
  taskRepository: InboundTaskRepository;
  processedStateRepository: InboundProcessedStateRepository;
  commentLock?: InboundCommentLock;
  ownMailboxAddresses?: readonly string[];
  clock?: () => Date;
  issueStatusRepository?: InboundIssueStatusRepository;
  nextActionRepository?: InboundNextActionRepository;
  threadAnswerRepository?: InboundThreadAnswerRepository;
  chatSpaceRepository?: InboundChatSpaceRepository;
  errorSink?: (error: unknown) => void;
  ownerReplyTask?: { bodyNote: string };
  ownMailboxDomains?: readonly string[];
  counterpartyKeyRules?: InboundCounterpartyKeyRules;
  sentMessagesOfThread?: (threadId: string) => Promise<SentMessage[]>;
  threadIdOfRfcMessageId: (rfcMessageId: string) => Promise<string | null>;
  inboundStatusWake?: {
    run(params: {
      issueUrl: string;
      message: InboundMessage;
      personToUs: PersonToUsJudgement;
      commentedAt: Date;
    }): Promise<unknown>;
  };
  workNeedGate?: {
    repository: InboundWorkNeedGateRepository;
    config: InboundWorkNeedGateConfig;
    readDutiesText: () => string;
    decisionLog: InboundWorkNeedGateDecisionLog;
    skippedMessageLog?: InboundWorkNeedGateSkippedMessageLog;
  };
  skippedMessageLog?: InboundWorkNeedGateSkippedMessageLog;
};

const errorReasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const inboundLinkedTaskOf = (
  message: InboundMessage,
  tasks: readonly CandidateTask[],
): CandidateTask | undefined =>
  inboundSameConversationTaskOf(
    message,
    [...new Map(tasks.map((task) => [task.issueUrl, task])).values()].filter(
      (task) =>
        inboundCandidateTaskIsLinkedToMessage(message, task) ||
        inboundCandidateTasksWithKeysOf(message, [task]).length > 0,
    ),
  );

const isChatSpaceLookupError = (
  error: unknown,
): error is InboundChatSpaceLookupError =>
  error instanceof InboundChatSpaceLookupError ||
  (error instanceof Error &&
    'status' in error &&
    (typeof error.status === 'number' || error.status === null) &&
    'retryable' in error &&
    typeof error.retryable === 'boolean');

const chatSpaceLookupFailureReasonOf = (
  error: unknown,
  message: InboundMessage,
): string => {
  const spaceName =
    error instanceof Error &&
    'spaceName' in error &&
    typeof error.spaceName === 'string'
      ? error.spaceName
      : (message.chatSpaceName ??
        spaceNameOfThreadName(message.conversationId) ??
        'unknown');
  const status =
    error instanceof Error &&
    'status' in error &&
    (typeof error.status === 'number' || error.status === null)
      ? error.status
      : 'unknown';
  return `Chat space lookup failed for ${spaceName} with status ${status}`;
};

const commentedIssueUrlsOf = (body: InboundOutcomeBody): readonly string[] => {
  if (body.outcome === 'ownerReplyTaskRouted')
    return [body.issueUrl, body.ownerReplyIssueUrl];
  if (body.outcome === 'threadMatchedWoken' && body.createdTask) return [];
  if (
    body.outcome === 'threadMatchedWoken' ||
    body.outcome === 'threadMatchedNotWoken' ||
    body.outcome === 'recordedToDigest' ||
    body.outcome === 'recorded' ||
    body.outcome === 'actionOnExistingTask'
  )
    return [body.issueUrl];
  return [];
};

const outcomesOfMessage = (
  outcomes: readonly InboundMessageOutcome[],
  messageKey: string,
): InboundMessageOutcome[] =>
  outcomes.filter((outcome) => outcome.messageKey === messageKey);

const completedBodyRetryOutcomeOf = (
  messageKey: string,
  succeededIssueUrls: readonly string[],
): InboundMessageOutcome => {
  const [issueUrl] = succeededIssueUrls;
  return issueUrl === undefined
    ? { messageKey, outcome: 'recordedWithoutDestination' }
    : { messageKey, outcome: 'recorded', issueUrl };
};

const taskBodyRecordsConversationAndSender = (
  body: string | null,
  message: InboundMessage,
): boolean => {
  if (body === null || message.conversationId.length === 0) return false;
  const lines = body.split('\n').map((line) => line.trim());
  return (
    lines.includes(`Conversation id: ${message.conversationId}`) &&
    lines.includes(`Sender: ${message.senderAddress}`)
  );
};

const inboundIdenticalMessageKeyOf = (
  message: InboundMessage,
): string | null => {
  const body = message.body.trim();
  if (body.length === 0) return null;
  return JSON.stringify([
    message.senderAddress,
    body,
    message.channel === 'gmail' ? message.subject : null,
  ]);
};

export type ProcessInboundMessagesInput = {
  project: InboundIngestProjectConfig;
  triageModel: string;
  criteriaText: string;
  messages: InboundMessage[];
  reserveNewTask: () => boolean;
  releaseNewTaskReservation?: () => void;
  ownerSenderIds?: readonly string[];
  ownDomains?: readonly string[];
  ownMailboxDomains?: readonly string[];
  counterpartyKeyRules?: InboundCounterpartyKeyRules;
  onBeforeProcessedMark?: (
    messageKey: string,
    outcomes: readonly InboundMessageOutcome[],
  ) => void | Promise<void>;
  onMessageSucceeded?: (messageKey: string) => void;
  onBatchOutcomes?: (batch: InboundOutcomeBatch) => Promise<void>;
  onRateLimited?: (
    message: InboundMessage,
    judgement: InboundTriageJudgement,
    sentRecordTasks: CandidateTask[],
  ) => Promise<void>;
  onTriageStarted?: (messageKeys: string[]) => void;
  onTriageEnded?: (messageKeys: string[]) => void;
  onLockAcquired?: (messageKeys: string[]) => void;
  onCandidateSearchStarted?: (messageKey: string) => void;
  onCandidateSearchEnded?: (messageKey: string) => void;
  onGithubWritten?: (messageKey: string) => void;
  onAlreadyProcessed?: (messageKey: string) => void | Promise<void>;
};

const uniqueRecipientRecordOwnerTaskOf = (
  message: InboundMessage,
  sentRecordTasks: readonly CandidateTask[],
  identifierMatchedTasks: readonly CandidateTask[],
  threadMatchedTasks: readonly CandidateTask[],
): CandidateTask | null => {
  if (message.channel !== 'gmail' || isCallNoticeInboundMessage(message))
    return null;
  if (identifierMatchedTasks.length === 1) return null;
  if (
    findSingleThreadMatchedTask(message, threadMatchedTasks).kind ===
    'singleThreadMatch'
  )
    return null;
  const owners = sentRecordTasks.filter(
    (task) => (task.recipientRecordedSentMessageIds?.length ?? 0) > 0,
  );
  const ownerIssueUrls = new Set(owners.map((task) => task.issueUrl));
  if (ownerIssueUrls.size !== 1) return null;
  return owners[0];
};

type InboundCandidateResult = {
  item: InboundTriageBatchItem;
  singleThreadMatchUrl: string | null;
  singleThreadMatchIsActual: boolean;
  trustedSentThreadMatch: boolean;
  phoneMatchUrls: string[];
  sentRecordTasks: CandidateTask[];
  rankedCounterpartyTasks: CandidateTask[];
  trustedCounterpartyOwnerUrl?: string;
};

const INBOUND_COMPANY_READING_BATCH_SIZE = 50;

const withCompanyNameMatches = (
  baseCandidates: CandidateTask[],
  boardTasks: CandidateTask[],
  coresByIssueUrl: ReadonlyMap<string, string[]>,
  matchedReadNamesOf: (core: string) => string[],
): CandidateTask[] => {
  const takenIssueUrls = new Set(
    baseCandidates.map((candidate) => candidate.issueUrl),
  );
  return [
    ...baseCandidates,
    ...boardTasks.flatMap((task) => {
      if (takenIssueUrls.has(task.issueUrl)) return [];
      const sharedNames = (coresByIssueUrl.get(task.issueUrl) ?? []).filter(
        (core) => matchedReadNamesOf(core).length > 0,
      );
      const sharedNamesReadAs = [
        ...new Set(sharedNames.flatMap(matchedReadNamesOf)),
      ];
      return sharedNames.length === 0
        ? []
        : [{ ...task, sharedNames, sharedNamesReadAs }];
    }),
  ].slice(0, INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE);
};

const usageOfRun = (run: InboundTriageRunResult): InboundTriageUsage => ({
  inputTokens: run.inputTokens,
  outputTokens: run.outputTokens,
});

const sumTriageUsages = (
  usages: readonly InboundTriageUsage[],
): InboundTriageUsage | null =>
  usages.length === 0
    ? null
    : usages.reduce((total, usage) => ({
        inputTokens: total.inputTokens + usage.inputTokens,
        outputTokens: total.outputTokens + usage.outputTokens,
      }));

/** Marks each candidate found by a key search with the key it matched. */
const withMatchedKey = (tasks: CandidateTask[], key: string): CandidateTask[] =>
  tasks.map((task) => ({
    ...task,
    matchedKeys: [...new Set([...(task.matchedKeys ?? []), key])],
  }));

export class ProcessInboundMessagesUseCase {
  private readonly retryMarkerKeys = new Set<string>();
  private readonly pendingRetryMarkerWrites = new Set<Promise<void>>();

  private readonly gateWrittenByPersonByKey = new Map<string, boolean>();

  private withGateAnswer(
    outcome: InboundMessageOutcome,
    triageCategoryBeforeWorkNeedByKey: Map<string, 'ignore' | 'record'>,
  ): InboundMessageOutcome {
    const writtenByPerson = this.gateWrittenByPersonByKey.get(
      outcome.messageKey,
    );
    const triageCategoryBeforeWorkNeed = triageCategoryBeforeWorkNeedByKey.get(
      outcome.messageKey,
    );
    const extraFields = {
      ...(writtenByPerson === undefined ? {} : { writtenByPerson }),
      ...(triageCategoryBeforeWorkNeed === undefined
        ? {}
        : { triageCategoryBeforeWorkNeed }),
    };
    return Object.keys(extraFields).length === 0
      ? outcome
      : { ...outcome, ...extraFields };
  }

  private readonly gateAnswerByMessage = new WeakMap<
    InboundMessage,
    { personToUs: boolean; writtenByPersonMissing: boolean }
  >();

  private readonly dependencies: ProcessInboundMessagesDependencies;
  private readonly companyReadingCache = new Map<string, string[] | null>();

  private async commentInboundMessageOnTask(
    issueUrl: string,
    message: InboundMessage,
  ): Promise<void> {
    const markerKey = `inbound-body-commented:${inboundMessageKeyOf(message)}:${issueUrl}`;
    if (!(await this.isRetryMarkerProcessed(markerKey))) {
      const writeCommentUnlessWritten = async (): Promise<void> => {
        const alreadyRecorded =
          this.dependencies.taskRepository.inboundMessageRecordedOn !==
            undefined &&
          (await this.dependencies.taskRepository.inboundMessageRecordedOn(
            issueUrl,
            message,
          ));
        if (alreadyRecorded) return;
        const taskText =
          (await this.dependencies.taskRepository.findTaskTextByIssueUrl?.(
            issueUrl,
            { rethrowOnError: true },
          )) ?? null;
        const headerOfMessage = inboundTaskCommentHeaderOf(message);
        const alreadyWritten =
          taskText?.inboundWrittenComments.some((comment) =>
            comment.startsWith(headerOfMessage),
          ) === true;
        if (alreadyWritten) return;
        await this.dependencies.taskRepository.commentOnTask(
          issueUrl,
          inboundTaskCommentBodyOf(message),
        );
      };
      if (this.dependencies.commentLock === undefined)
        await writeCommentUnlessWritten();
      else
        await this.dependencies.commentLock.withLock(
          issueUrl,
          writeCommentUnlessWritten,
        );
      const markerWrite = this.markRetryMarkers([markerKey]);
      this.pendingRetryMarkerWrites.add(markerWrite);
      void markerWrite.then(
        () => this.pendingRetryMarkerWrites.delete(markerWrite),
        () => undefined,
      );
      await markerWrite.catch(() => undefined);
    }
    const statusWake = this.dependencies.inboundStatusWake;
    if (statusWake === undefined) return;
    const gateAnswer = this.gateAnswerByMessage.get(message);
    const hasAnswer =
      gateAnswer !== undefined && !gateAnswer.writtenByPersonMissing;
    if (gateAnswer === undefined)
      console.error(
        `ProcessInboundMessagesUseCase: no model answer on whether message ${message.messageId} was written to us; ${issueUrl} is not moved now and the question is asked again`,
      );
    else if (gateAnswer.writtenByPersonMissing)
      console.error(
        `ProcessInboundMessagesUseCase: the gate reply for message ${message.messageId} has no writtenByPerson; ${issueUrl} is not moved now and the question is asked again`,
      );
    const commentedAt = new Date();
    const askable =
      this.dependencies.workNeedGate !== undefined &&
      message.origin !== 'calendarDecline';
    try {
      await statusWake.run({
        issueUrl,
        message,
        personToUs: hasAnswer ? gateAnswer.personToUs : askable ? null : false,
        commentedAt,
      });
    } catch (error) {
      console.error(
        `ProcessInboundMessagesUseCase: moving ${issueUrl} to Awaiting Workspace failed after the comment for message ${message.messageId} was written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  constructor(dependencies: ProcessInboundMessagesDependencies) {
    this.dependencies = {
      ...dependencies,
      taskRepository: excludingRuleFixTasks(dependencies.taskRepository),
    };
  }

  private async withDirectMessageSpace(
    message: InboundMessage,
    ownerSenderIds: readonly string[],
  ): Promise<InboundMessage> {
    const isAnswerSender =
      message.isSentByMailbox || ownerSenderIds.includes(message.senderAddress);
    if (
      message.channel !== 'chat' ||
      !isAnswerSender ||
      message.directMessageSpaceName !== undefined
    )
      return message;
    const repository = this.dependencies.chatSpaceRepository;
    if (repository === undefined) return message;
    const spaceName =
      message.chatSpaceName ?? spaceNameOfThreadName(message.conversationId);
    if (spaceName === null)
      throw new Error(
        `chat message ${message.messageId} carries no space name to classify its space`,
      );
    return (await repository.isDirectMessageSpace(spaceName))
      ? { ...message, directMessageSpaceName: spaceName }
      : message;
  }

  private async executeWithinCycle(
    input: ProcessInboundMessagesInput,
  ): Promise<ProcessInboundMessagesResult> {
    const recentInboundTasks: CandidateTask[] = [];
    const recentInboundTaskCommentLookupFailures: InboundTaskCommentLookupFailure[] =
      [];
    const sameEventTaskUrlByMessageId = new Map<string, string>();
    const taskUrlByRecordKey = new Map<string, string>();
    const calendarDeclineTaskUrlByConversationId = new Map<string, string>();
    const onGithubWritten = input.onGithubWritten;
    const outcomes: InboundMessageOutcome[] = [];
    const triageUsages: InboundTriageUsage[] = [];
    const createdBySameMatter = new Map<string, CandidateTask>();
    const createdByIdenticalMessage = new Map<string, CandidateTask>();
    const threadTaskByMessageKey = new Map<string, string>();
    const threadMatchIsActualByMessageKey = new Map<string, boolean>();
    const trustedSentThreadMatchByMessageKey = new Map<string, boolean>();
    const phoneTaskUrlsByMessageKey = new Map<string, string[]>();
    const sentRecordTasksByMessageKey = new Map<string, CandidateTask[]>();
    const rankedCounterpartyTasksByMessageKey = new Map<
      string,
      CandidateTask[]
    >();
    const gateWorkNeededByMessageKey = new Map<string, boolean | null>();
    const triageCategoryBeforeWorkNeedByKey = new Map<
      string,
      'ignore' | 'record'
    >();
    const ownerReplyTaskUrlByThread = new Map<string, string>();
    const threadAnswerMessageKeys = new Set<string>();
    let searchRateLimitError: InboundSearchRateLimitError | null = null;
    let recentInboundTaskSearchError: unknown = null;
    const state = this.dependencies.processedStateRepository;
    const notifyMessageSucceeded = (messageKey: string): void => {
      input.onMessageSucceeded?.(messageKey);
    };
    let githubWriteTurn = Promise.resolve();
    let previousBatchCompletion = Promise.resolve();
    const uniqueMessages = [
      ...new Map(
        input.messages.map((message) => [
          inboundMessageKeyOf(message),
          message,
        ]),
      ).values(),
    ];
    const hasDuplicateDelivery =
      input.messages.length !== uniqueMessages.length;
    const messagesToTriage = uniqueMessages.filter(
      (message) =>
        !isSkippedInboundMessage(message, input.project.skipLabelIds) &&
        message.origin !== 'calendarDecline' &&
        !isCalendarNotificationInboundMessage(message),
    );
    if (
      messagesToTriage.length > 0 &&
      this.dependencies.taskRepository
        .searchOpenTasksCreatedFromInboundSince !== undefined
    ) {
      const parsedSentAtMilliseconds = messagesToTriage
        .map((message) => Date.parse(message.sentAtIso))
        .filter((sentAtMilliseconds) => !Number.isNaN(sentAtMilliseconds));
      if (parsedSentAtMilliseconds.length > 0) {
        const earliestSentAtMs = Math.min(...parsedSentAtMilliseconds);
        try {
          const recentInboundTaskSearchResult =
            await this.dependencies.taskRepository.searchOpenTasksCreatedFromInboundSince(
              input.project.taskRepository,
              new Date(earliestSentAtMs - 24 * 60 * 60 * 1000).toISOString(),
            );
          recentInboundTasks.push(
            ...recentInboundTaskSearchResult.tasks,
            ...recentInboundTaskSearchResult.commentLookupFailures.map(
              ({ task }) => task,
            ),
          );
          recentInboundTaskCommentLookupFailures.push(
            ...recentInboundTaskSearchResult.commentLookupFailures,
          );
        } catch (error) {
          if (error instanceof InboundSearchRateLimitError)
            searchRateLimitError = error;
          else recentInboundTaskSearchError = error;
        }
      }
    }
    const messageOrder = new Map(
      uniqueMessages.map((message, index) => [
        inboundMessageKeyOf(message),
        index,
      ]),
    );
    for (const messageBatch of chunkInboundItems(
      uniqueMessages,
      INBOUND_TRIAGE_BATCH_MAX_MESSAGES,
    )) {
      const outcomesBeforeBatch = outcomes.length;
      const triageUsagesBeforeBatch = triageUsages.length;
      const aiItems: InboundTriageBatchItem[] = [];
      const noWorkCounterpartyTasksByMessageKey = new Map<
        string,
        CandidateTask[]
      >();
      const seenMessageKeys = new Set<string>();
      const candidatePreparationByMessageKey = new Map<
        string,
        Promise<{
          candidateResult: InboundCandidateResult;
          item: InboundTriageBatchItem;
          usage: InboundTriageUsage | null;
        }>
      >();
      let candidatePreparationsStarted = false;
      const startCandidatePreparations = (): void => {
        if (candidatePreparationsStarted) return;
        candidatePreparationsStarted = true;
        const eligibleMessages = messageBatch.filter(
          (message) =>
            !isSkippedInboundMessage(message, input.project.skipLabelIds) &&
            message.origin !== 'calendarDecline' &&
            !isCalendarNotificationInboundMessage(message),
        );
        const pending = [...eligibleMessages];
        let nextIndex = 0;
        const worker = async (): Promise<void> => {
          while (nextIndex < pending.length) {
            if (searchRateLimitError !== null) return;
            const message = pending[nextIndex++];
            input.onCandidateSearchStarted?.(inboundMessageKeyOf(message));
            const preparation = (async () => {
              try {
                const candidateResult = await this.candidatesOf(
                  message,
                  input.project,
                  input.ownMailboxDomains ??
                    input.ownDomains ??
                    this.dependencies.ownMailboxDomains ??
                    [],
                  input.counterpartyKeyRules ??
                    this.dependencies.counterpartyKeyRules ??
                    EMPTY_INBOUND_COUNTERPARTY_KEY_RULES,
                );
                const distinctNames =
                  await this.appendDistinctiveNameCandidates(
                    message,
                    input.project,
                    candidateResult.item,
                    input.triageModel,
                  );
                const companyReadings =
                  await this.appendCompanyReadingCandidates(
                    message,
                    input.project,
                    distinctNames.item,
                    input.triageModel,
                  );
                return {
                  candidateResult,
                  item: companyReadings.item,
                  usage: sumTriageUsages(
                    [distinctNames.usage, companyReadings.usage].filter(
                      (usage): usage is InboundTriageUsage => usage !== null,
                    ),
                  ),
                };
              } finally {
                input.onCandidateSearchEnded?.(inboundMessageKeyOf(message));
              }
            })();
            candidatePreparationByMessageKey.set(
              inboundMessageKeyOf(message),
              preparation,
            );
            await preparation.catch((error: unknown) => {
              if (error instanceof InboundSearchRateLimitError)
                searchRateLimitError = error;
            });
          }
        };
        void Promise.all(
          Array.from(
            {
              length: Math.min(
                uniqueMessages.length > INBOUND_TRIAGE_BATCH_MAX_MESSAGES
                  ? 8
                  : 1,
                pending.length,
              ),
            },
            () => worker(),
          ),
        );
      };
      for (const message of messageBatch) {
        const messageKey = inboundMessageKeyOf(message);
        if (seenMessageKeys.has(messageKey)) continue;
        seenMessageKeys.add(messageKey);
        if (await state.isProcessed(messageKey)) {
          await input.onAlreadyProcessed?.(messageKey);
          continue;
        }
        const workNeedGate = this.dependencies.workNeedGate;
        const isOwnerSideMessage =
          message.isSentByMailbox ||
          (input.ownerSenderIds ?? []).includes(message.senderAddress);
        if (
          workNeedGate !== undefined &&
          !isOwnerSideMessage &&
          message.origin !== 'calendarDecline'
        ) {
          const timestamp = (
            this.dependencies.clock ?? (() => new Date())
          )().toISOString();
          let gateRun: Awaited<
            ReturnType<InboundWorkNeedGateRepository['judge']>
          > | null = null;
          let gateJudgement: InboundWorkNeedGateJudgement | null = null;
          let gateError: unknown = null;
          let inputTokens = 0;
          let outputTokens = 0;
          let latencyMs = 0;
          for (
            let attempt = 0;
            attempt < 2 && gateJudgement === null;
            attempt += 1
          ) {
            try {
              const dutiesText = workNeedGate.readDutiesText();
              if (dutiesText.trim() === '')
                throw new Error('duty list is empty');
              const run = await workNeedGate.repository.judge({
                model: workNeedGate.config.model,
                systemPrompt: buildInboundWorkNeedGateSystemPrompt(
                  dutiesText,
                  input.criteriaText,
                ),
                userPrompt: buildInboundWorkNeedGateUserPrompt({
                  sender: message.senderAddress,
                  subject: message.subject,
                  body: message.body,
                }),
              });
              inputTokens += run.inputTokens;
              outputTokens += run.outputTokens;
              latencyMs += run.latencyMs ?? 0;
              const parsed = parseInboundWorkNeedGateReply(run.text);
              if (!parsed.ok) throw new Error(parsed.error);
              gateRun = {
                ...run,
                inputTokens,
                outputTokens,
                latencyMs,
              };
              gateJudgement = parsed.judgement;
              if (parsed.judgement.writtenByPerson !== undefined)
                this.gateWrittenByPersonByKey.set(
                  inboundMessageKeyOf(message),
                  parsed.judgement.writtenByPerson,
                );
              this.gateAnswerByMessage.set(message, {
                personToUs: personToUsJudgementOf(parsed.judgement),
                writtenByPersonMissing:
                  parsed.judgement.writtenByPerson === undefined,
              });
            } catch (error) {
              gateError = error;
            }
          }
          if (gateRun === null || gateJudgement === null) {
            await workNeedGate.decisionLog.append({
              messageId: message.messageId,
              sender: message.senderAddress,
              subject: message.subject,
              outcome: 'failed',
              workNeeded: null,
              duty: null,
              reason: null,
              model: workNeedGate.config.model,
              inputTokens: null,
              outputTokens: null,
              latencyMs: null,
              timestamp,
              error: errorReasonOf(gateError),
            });
          }
          if (gateRun !== null && gateJudgement !== null) {
            gateWorkNeededByMessageKey.set(
              messageKey,
              gateJudgement.workNeeded,
            );
            await workNeedGate.decisionLog.append({
              messageId: message.messageId,
              sender: message.senderAddress,
              subject: message.subject,
              outcome: 'judged',
              workNeeded: gateJudgement.workNeeded,
              duty: gateJudgement.duty,
              reason: gateJudgement.reason,
              model: workNeedGate.config.model,
              inputTokens: gateRun.inputTokens,
              outputTokens: gateRun.outputTokens,
              latencyMs: gateRun.latencyMs ?? 0,
              timestamp,
              error: null,
            });
            if (!gateJudgement.workNeeded) {
              const counterpartyTasks = await this.openTasksOfCounterpartyOf(
                message,
                input.project,
                input.ownMailboxDomains ?? input.ownDomains ?? [],
                (
                  input.counterpartyKeyRules ??
                  this.dependencies.counterpartyKeyRules ??
                  EMPTY_INBOUND_COUNTERPARTY_KEY_RULES
                ).notificationPlatformDomains,
              );
              const counterpartyTaskUrls = [
                ...new Set(counterpartyTasks.map((task) => task.issueUrl)),
              ];
              if (
                counterpartyTaskUrls.length === 1 &&
                gateJudgement.category === 'record'
              ) {
                await this.commentInboundMessageOnTask(
                  counterpartyTaskUrls[0],
                  message,
                );
                outcomes.push({
                  messageKey,
                  outcome: 'threadMatchedNotWoken',
                  issueUrl: counterpartyTaskUrls[0],
                  category: 'record',
                });

                await input.onBeforeProcessedMark?.(
                  messageKey,
                  outcomesOfMessage(outcomes, messageKey),
                );
                await state.markProcessed([messageKey]);
                notifyMessageSucceeded(messageKey);
                continue;
              }
              if (counterpartyTaskUrls.length === 0) {
                try {
                  const skippedMessageLog = this.dependencies.skippedMessageLog;
                  if (skippedMessageLog === undefined)
                    throw new Error('skippedMessageLog is not configured');
                  await skippedMessageLog.append({
                    messageId: message.messageId,
                    sender: message.senderAddress,
                    subject: message.subject,
                    receivedAt: message.sentAtIso,
                    reason:
                      gateJudgement.category === 'record'
                        ? 'gateRecorded'
                        : 'gateIgnored',
                  });
                } catch (error) {
                  this.dependencies.errorSink?.(error);
                  outcomes.push({
                    messageKey,
                    outcome: 'failed',
                    reason: errorReasonOf(error),
                  });
                  continue;
                }
                outcomes.push({ messageKey, outcome: 'ignored' });
                await input.onBeforeProcessedMark?.(
                  messageKey,
                  outcomesOfMessage(outcomes, messageKey),
                );
                await state.markProcessed([messageKey]);
                notifyMessageSucceeded(messageKey);
                continue;
              }
              noWorkCounterpartyTasksByMessageKey.set(
                messageKey,
                counterpartyTasks,
              );
            }
          }
        }
        const bodyDoneKey = `inbound-body-done:${messageKey}`;
        if (await this.isRetryMarkerProcessed(bodyDoneKey)) {
          let retrySentRecordResult: Awaited<
            ReturnType<typeof this.postSentRecordComments>
          >;
          try {
            const sentRecordTasks = await this.sentRecordTasksOf(
              message,
              input.project,
            );
            const eligibleSentRecordTasks = eligibleCandidatesOf(
              trackerKeyOf(message),
              sentRecordTasks,
            );
            const partyResult = await this.partySentRecordTasksOf(
              message,
              eligibleSentRecordTasks,
              input.triageModel,
            );
            if (partyResult.usage !== null)
              triageUsages.push(partyResult.usage);
            sentRecordTasksByMessageKey.set(messageKey, partyResult.tasks);
            retrySentRecordResult = await this.postSentRecordComments(
              message,
              partyResult.tasks,
              new Set(),
              onGithubWritten,
            );
            outcomes.push(...retrySentRecordResult.outcomes);
          } catch (error) {
            this.pushFailureOutcome(outcomes, messageKey, error);
            continue;
          }
          if (
            !retrySentRecordResult.rateLimited &&
            retrySentRecordResult.failures.length === 0
          ) {
            if (retrySentRecordResult.outcomes.length === 0)
              outcomes.push(
                completedBodyRetryOutcomeOf(
                  messageKey,
                  retrySentRecordResult.succeededIssueUrls,
                ),
              );
            await input.onBeforeProcessedMark?.(
              messageKey,
              outcomesOfMessage(outcomes, messageKey),
            );
            await state.markProcessed([messageKey]);
            notifyMessageSucceeded(messageKey);
          } else {
            await this.markSentRecordFailureMarkers(
              messageKey,
              new Set(),
              retrySentRecordResult.succeededIssueUrls,
            );
            if (retrySentRecordResult.rateLimited)
              outcomes.push({
                messageKey,
                outcome: 'searchRateLimited',
                reason: retrySentRecordResult.reason,
                resetAtEpochSeconds: retrySentRecordResult.resetAtEpochSeconds,
              });
            else
              outcomes.push({
                messageKey,
                outcome: 'failed',
                reason: retrySentRecordResult.failures.join('\n'),
              });
          }
          continue;
        }
        const threadAnswerRepository = this.dependencies.threadAnswerRepository;
        const ownerReplyEnabled = (input.ownerSenderIds ?? []).length > 0;
        if (ownerReplyEnabled && threadAnswerRepository !== undefined) {
          let threadAnswer: ReturnType<typeof inboundThreadAnswerOf>;
          let answerRecorded = false;
          try {
            threadAnswer = inboundThreadAnswerOf(
              await this.withDirectMessageSpace(
                message,
                input.ownerSenderIds ?? [],
              ),
              input.ownerSenderIds ?? [],
            );
          } catch (error) {
            if (!isChatSpaceLookupError(error)) {
              outcomes.push({
                messageKey,
                outcome: 'failed',
                reason: errorReasonOf(error),
              });
              continue;
            }
            this.dependencies.errorSink?.(
              new Error(chatSpaceLookupFailureReasonOf(error, message), {
                cause: error,
              }),
            );
            if (error.retryable) continue;
            try {
              threadAnswer = inboundThreadAnswerOf(
                message,
                input.ownerSenderIds ?? [],
              );
            } catch (recordError) {
              outcomes.push({
                messageKey,
                outcome: 'failed',
                reason: errorReasonOf(recordError),
              });
              continue;
            }
            if (threadAnswer !== null) {
              try {
                await threadAnswerRepository.recordAnswer(threadAnswer);
              } catch (recordError) {
                outcomes.push({
                  messageKey,
                  outcome: 'failed',
                  reason: errorReasonOf(recordError),
                });
                continue;
              }
              answerRecorded = true;
              threadAnswerMessageKeys.add(messageKey);
            }
          }
          if (threadAnswer !== null && !answerRecorded) {
            try {
              await threadAnswerRepository.recordAnswer(threadAnswer);
            } catch (recordError) {
              outcomes.push({
                messageKey,
                outcome: 'failed',
                reason: errorReasonOf(recordError),
              });
              continue;
            }
            threadAnswerMessageKeys.add(messageKey);
          }
        }
        if (isSkippedInboundMessage(message, input.project.skipLabelIds)) {
          const skipReason = inboundMessageSkipReason(
            message,
            input.project.skipLabelIds,
          );
          if (skipReason !== null)
            outcomes.push({
              messageKey,
              outcome: 'skipped',
              reason: skipReason,
            });
          await input.onBeforeProcessedMark?.(
            messageKey,
            outcomesOfMessage(outcomes, messageKey),
          );
          await state.markProcessed([messageKey]);
          notifyMessageSucceeded(messageKey);
          continue;
        }
        if (isCalendarNotificationInboundMessage(message)) {
          outcomes.push({
            messageKey,
            outcome: 'calendarNotificationExcluded',
          });
          await input.onBeforeProcessedMark?.(
            messageKey,
            outcomesOfMessage(outcomes, messageKey),
          );
          await state.markProcessed([messageKey]);
          notifyMessageSucceeded(messageKey);
          continue;
        }
        if (searchRateLimitError !== null) {
          outcomes.push({
            messageKey,
            outcome: 'searchRateLimited',
            reason: searchRateLimitError.message,
            resetAtEpochSeconds: searchRateLimitError.resetAtEpochSeconds,
          });
          continue;
        }
        if (recentInboundTaskSearchError !== null) {
          outcomes.push({
            messageKey,
            outcome: 'failed',
            reason: errorReasonOf(recentInboundTaskSearchError),
          });
          continue;
        }
        const linkedCommentLookupFailure =
          recentInboundTaskCommentLookupFailures.find(
            ({ task }) => inboundLinkedTaskOf(message, [task]) !== undefined,
          );
        if (linkedCommentLookupFailure !== undefined) {
          outcomes.push({
            messageKey,
            outcome: 'failed',
            reason: `comment lookup of the linked task ${linkedCommentLookupFailure.task.issueUrl} failed: ${linkedCommentLookupFailure.reason}`,
          });
          continue;
        }
        let trustedCounterpartyOwnerUrlToMark: string | undefined;
        if (message.origin === 'calendarDecline') {
          try {
            const existingIssueUrl =
              calendarDeclineTaskUrlByConversationId.get(
                message.conversationId,
              ) ??
              (
                await this.dependencies.taskRepository.searchOpenTasksRecordingConversation(
                  input.project,
                  message.conversationId,
                )
              ).find(
                (task) =>
                  !isInboundDigestIssueTitle(task.title) &&
                  (task.body ?? '')
                    .split('\n')
                    .map((line) => line.trim())
                    .includes(`Conversation id: ${message.conversationId}`),
              )?.issueUrl;
            const judgement: InboundTriageJudgement = {
              messageId: message.messageId,
              category: 'action',
              destination:
                existingIssueUrl === undefined
                  ? { kind: 'newTask' }
                  : { kind: 'existingTask', issueUrl: existingIssueUrl },
            };
            const body = await this.act(
              message,
              judgement,
              input.project,
              createdBySameMatter,
              createdByIdenticalMessage,
              null,
              false,
              false,
              [],
              [],
              ownerReplyTaskUrlByThread,
              input.reserveNewTask,
              input.releaseNewTaskReservation,
              onGithubWritten,
            );
            outcomes.push({ messageKey, ...body });
            if (body.outcome === 'rateLimited')
              await this.handOverRateLimitedMessage(
                input,
                message,
                judgement,
                [],
                notifyMessageSucceeded,
              );
            if (
              body.outcome === 'failed' ||
              body.outcome === 'rateLimited' ||
              body.outcome === 'searchRateLimited' ||
              body.outcome === 'unjudged'
            )
              continue;
            if ('issueUrl' in body && message.conversationId !== '')
              calendarDeclineTaskUrlByConversationId.set(
                message.conversationId,
                body.issueUrl,
              );
          } catch (error) {
            this.pushFailureOutcome(outcomes, messageKey, error);
            continue;
          }
          await input.onBeforeProcessedMark?.(
            messageKey,
            outcomesOfMessage(outcomes, messageKey),
          );
          await state.markProcessed([messageKey]);
          notifyMessageSucceeded(messageKey);
          continue;
        }
        try {
          if (messageBatch.length > 1) startCandidatePreparations();
          const prepared =
            candidatePreparationByMessageKey.get(messageKey) ??
            (async () => {
              input.onCandidateSearchStarted?.(messageKey);
              try {
                const candidateResult = await this.candidatesOf(
                  message,
                  input.project,
                  input.ownMailboxDomains ??
                    input.ownDomains ??
                    this.dependencies.ownMailboxDomains ??
                    [],
                  input.counterpartyKeyRules ??
                    this.dependencies.counterpartyKeyRules ??
                    EMPTY_INBOUND_COUNTERPARTY_KEY_RULES,
                );
                const distinctNames =
                  await this.appendDistinctiveNameCandidates(
                    message,
                    input.project,
                    candidateResult.item,
                    input.triageModel,
                  );
                const companyReadings =
                  await this.appendCompanyReadingCandidates(
                    message,
                    input.project,
                    distinctNames.item,
                    input.triageModel,
                  );
                return {
                  candidateResult,
                  item: companyReadings.item,
                  usage: sumTriageUsages(
                    [distinctNames.usage, companyReadings.usage].filter(
                      (usage): usage is InboundTriageUsage => usage !== null,
                    ),
                  ),
                };
              } finally {
                input.onCandidateSearchEnded?.(messageKey);
              }
            })();
          const {
            candidateResult,
            item: candidateItem,
            usage,
          } = await prepared;
          const linkedTask = inboundLinkedTaskOf(message, [
            ...recentInboundTasks,
            ...candidateItem.candidates,
          ]);
          const candidates =
            linkedTask === undefined
              ? candidateItem.candidates
              : [
                  linkedTask,
                  ...candidateItem.candidates.filter(
                    (candidate) => candidate.issueUrl !== linkedTask.issueUrl,
                  ),
                ].slice(0, INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE);
          const candidateItemWithLinkedTask = {
            ...candidateItem,
            candidates,
          };
          if (usage !== null) triageUsages.push(usage);
          const partyResult = await this.partySentRecordTasksOf(
            message,
            candidateResult.sentRecordTasks,
            input.triageModel,
          );
          if (partyResult.usage !== null) triageUsages.push(partyResult.usage);

          if (candidateResult.trustedCounterpartyOwnerUrl !== undefined) {
            await this.commentInboundMessageOnTask(
              candidateResult.trustedCounterpartyOwnerUrl,
              message,
            );
            onGithubWritten?.(messageKey);
            await this.clearNextActionAfterRecord(
              candidateResult.trustedCounterpartyOwnerUrl,
            );
            outcomes.push({
              messageKey,
              outcome: 'threadMatchedWoken',
              issueUrl: candidateResult.trustedCounterpartyOwnerUrl,
              createdTask: false,
            });
            trustedCounterpartyOwnerUrlToMark =
              candidateResult.trustedCounterpartyOwnerUrl;
          } else {
            const noWorkCounterpartyTasks =
              noWorkCounterpartyTasksByMessageKey.get(messageKey);
            aiItems.push(
              noWorkCounterpartyTasks === undefined
                ? candidateItemWithLinkedTask
                : {
                    ...candidateItemWithLinkedTask,
                    candidates: mergeCandidateTasks(
                      candidateItemWithLinkedTask.candidates,
                      noWorkCounterpartyTasks,
                    ),
                  },
            );

            if (
              linkedTask === undefined &&
              candidateResult.singleThreadMatchUrl !== null
            )
              threadTaskByMessageKey.set(
                messageKey,
                candidateResult.singleThreadMatchUrl,
              );
            threadMatchIsActualByMessageKey.set(
              messageKey,
              candidateResult.singleThreadMatchIsActual &&
                linkedTask === undefined,
            );
            trustedSentThreadMatchByMessageKey.set(
              messageKey,
              candidateResult.trustedSentThreadMatch &&
                linkedTask === undefined,
            );
            if (candidateResult.phoneMatchUrls.length > 0)
              phoneTaskUrlsByMessageKey.set(
                messageKey,
                candidateResult.phoneMatchUrls,
              );
            sentRecordTasksByMessageKey.set(messageKey, partyResult.tasks);
            rankedCounterpartyTasksByMessageKey.set(
              messageKey,
              candidateResult.rankedCounterpartyTasks,
            );
          }
        } catch (error) {
          if (error instanceof InboundSearchRateLimitError) {
            searchRateLimitError = error;
            outcomes.push({
              messageKey,
              outcome: 'searchRateLimited',
              reason: error.message,
              resetAtEpochSeconds: error.resetAtEpochSeconds,
            });
            continue;
          }
          outcomes.push({
            messageKey,
            outcome: 'failed',
            reason: errorReasonOf(error),
          });
        }
        if (trustedCounterpartyOwnerUrlToMark !== undefined) {
          await input.onBeforeProcessedMark?.(
            messageKey,
            outcomesOfMessage(outcomes, messageKey),
          );
          await state.markProcessed([messageKey]);
          notifyMessageSucceeded(messageKey);
          continue;
        }
      }
      const triageBatches = chunkInboundItems(
        aiItems,
        INBOUND_TRIAGE_BATCH_MAX_MESSAGES,
      );
      const earlierBatchesCompletion = previousBatchCompletion;
      const triagePromises = triageBatches.map(async (batch) => {
        const previousTurn = githubWriteTurn;
        let releaseTurn: () => void = () => undefined;
        githubWriteTurn = new Promise<void>((resolve) => {
          releaseTurn = resolve;
        });
        try {
          await this.triageAndAct(
            input,
            batch,
            outcomes,
            triageUsages,
            createdBySameMatter,
            createdByIdenticalMessage,
            threadTaskByMessageKey,
            threadMatchIsActualByMessageKey,
            trustedSentThreadMatchByMessageKey,
            phoneTaskUrlsByMessageKey,
            sentRecordTasksByMessageKey,
            rankedCounterpartyTasksByMessageKey,
            ownerReplyTaskUrlByThread,
            input.reserveNewTask,
            input.releaseNewTaskReservation,
            threadAnswerMessageKeys,
            notifyMessageSucceeded,
            input.onTriageStarted,
            input.onTriageEnded,
            onGithubWritten,
            hasDuplicateDelivery,
            async () => {
              await previousTurn;
              return releaseTurn;
            },
            recentInboundTasks,
            sameEventTaskUrlByMessageId,
            taskUrlByRecordKey,
            () => earlierBatchesCompletion,
            gateWorkNeededByMessageKey,
            triageCategoryBeforeWorkNeedByKey,
          );
        } finally {
          releaseTurn();
        }
      });
      const previousBatchReport = previousBatchCompletion;
      const batchCompletion = Promise.all(triagePromises).then(async () => {
        await previousBatchReport;
        await input.onBatchOutcomes?.({
          messages: messageBatch,
          outcomes: outcomes
            .slice(outcomesBeforeBatch)
            .map((outcome) =>
              this.withGateAnswer(outcome, triageCategoryBeforeWorkNeedByKey),
            ),
          triageUsages: triageUsages.slice(triageUsagesBeforeBatch),
        });
      });
      previousBatchCompletion = batchCompletion;
    }
    await previousBatchCompletion;
    return {
      outcomes: outcomes
        .map((outcome, index) => ({ outcome, index }))
        .sort(
          (left, right) =>
            (messageOrder.get(left.outcome.messageKey) ??
              uniqueMessages.length) -
              (messageOrder.get(right.outcome.messageKey) ??
                uniqueMessages.length) || left.index - right.index,
        )
        .map(({ outcome }) =>
          this.withGateAnswer(outcome, triageCategoryBeforeWorkNeedByKey),
        ),
      triageUsages,
    };
  }

  async finishRateLimitedMessage(input: {
    message: InboundMessage;
    judgement: InboundTriageJudgement;
    project: InboundIngestProjectConfig;
    sentRecordTasks: CandidateTask[];
    writtenIssueUrls: readonly string[] | null;
    reserveNewTask: () => boolean;
  }): Promise<{
    outcomes: InboundMessageOutcome[];
    writtenIssueUrls: string[] | null;
  }> {
    const messageKey = inboundMessageKeyOf(input.message);
    const outcomes: InboundMessageOutcome[] = [];
    let writtenIssueUrls = input.writtenIssueUrls;
    if (writtenIssueUrls === null) {
      const existingTask =
        input.message.conversationId.length === 0
          ? undefined
          : (
              await this.dependencies.taskRepository.searchOpenTasksRecordingConversation(
                input.project,
                input.message.conversationId,
              )
            )[0];
      const body = await this.act(
        input.message,
        existingTask === undefined
          ? input.judgement
          : {
              messageId: input.message.messageId,
              category: 'record',
              destination: {
                kind: 'existingTask',
                issueUrl: existingTask.issueUrl,
              },
            },
        input.project,
        new Map(),
        new Map(),
        existingTask?.issueUrl ?? null,
        existingTask !== undefined,
        false,
        [],
        [],
        new Map(),
        input.reserveNewTask,
      );
      outcomes.push({ messageKey, ...body });
      const commentedIssueUrls = commentedIssueUrlsOf(body);
      if (
        body.outcome === 'rateLimited' ||
        ((body.outcome === 'failed' || body.outcome === 'searchRateLimited') &&
          commentedIssueUrls.length === 0)
      )
        return { outcomes, writtenIssueUrls: null };
      writtenIssueUrls = commentedIssueUrls;
    }
    const sentRecordResult = await this.postSentRecordComments(
      input.message,
      input.sentRecordTasks,
      new Set(writtenIssueUrls),
    );
    outcomes.push(...sentRecordResult.outcomes);
    if (sentRecordResult.rateLimited)
      outcomes.push({
        messageKey,
        outcome: 'searchRateLimited',
        reason: sentRecordResult.reason,
        resetAtEpochSeconds: sentRecordResult.resetAtEpochSeconds,
      });
    else if (sentRecordResult.failures.length > 0)
      outcomes.push({
        messageKey,
        outcome: 'failed',
        reason: sentRecordResult.failures.join('\n'),
      });
    return {
      outcomes,
      writtenIssueUrls: [
        ...writtenIssueUrls,
        ...sentRecordResult.succeededIssueUrls,
      ],
    };
  }

  isProcessed(messageKey: string): Promise<boolean> {
    return this.dependencies.processedStateRepository.isProcessed(messageKey);
  }

  async execute(
    suppliedInput: ProcessInboundMessagesInput,
  ): Promise<ProcessInboundMessagesResult> {
    const input: ProcessInboundMessagesInput = {
      ...suppliedInput,
      messages: suppliedInput.messages.map((message) =>
        withForwardedSmsOrigin(
          message,
          this.dependencies.ownMailboxAddresses ?? [],
        ),
      ),
    };
    const messageKeys = [
      ...new Set(input.messages.map(inboundMessageKeyOf)),
    ].sort();
    const messageLocks = await Promise.all(
      messageKeys.map((messageKey) =>
        acquireInboundMessageLock(
          this.dependencies.processedStateRepository,
          messageKey,
        ),
      ),
    );
    const issueStatusRepository = this.dependencies.issueStatusRepository;
    const nextActionRepository = this.dependencies.nextActionRepository;
    try {
      input.onLockAcquired?.(messageKeys);
      if (issueStatusRepository?.beginCycle !== undefined)
        issueStatusRepository.beginCycle();
      if (nextActionRepository?.beginCycle !== undefined)
        nextActionRepository.beginCycle();
      this.dependencies.taskRepository.beginSearchCycle?.();
      try {
        const result = await this.executeWithinCycle(input);
        await this.awaitPendingRetryMarkerWrites();
        return result;
      } catch (error) {
        await this.awaitPendingRetryMarkerWrites().catch(() => undefined);
        throw error;
      }
    } finally {
      if (issueStatusRepository?.endCycle !== undefined)
        issueStatusRepository.endCycle();
      if (nextActionRepository?.endCycle !== undefined)
        nextActionRepository.endCycle();
      this.dependencies.taskRepository.endSearchCycle?.();
      messageLocks.forEach((lock) => lock.release());
    }
  }

  private async appendDistinctiveNameCandidates(
    message: InboundMessage,
    project: InboundIngestProjectConfig,
    item: InboundTriageBatchItem,
    model: string,
  ): Promise<{
    item: InboundTriageBatchItem;
    usage: InboundTriageUsage | null;
  }> {
    if (
      message.channel !== 'chat' &&
      meetingNameOfInboundMessage(message) === null
    )
      return { item, usage: null };
    const extraction = await this.dependencies.triageRepository.runTriage({
      model,
      prompt: buildInboundDistinctiveNamesPrompt(message),
    });
    const names = parseInboundDistinctiveNames(extraction.rawText, message);
    const matchesByName = await Promise.all(
      names.map((name) =>
        this.dependencies.taskRepository.searchOpenTasksMentioning(
          project,
          name,
          {
            includeTitle: true,
            includeComments: true,
            includeCommentBodies: true,
            ...(meetingNameOfInboundMessage(message) !== null
              ? { limit: 1000 }
              : {}),
          },
        ),
      ),
    );
    const sharedNamesByUrl = new Map<string, string[]>();
    for (const [nameIndex, matches] of matchesByName.entries()) {
      for (const match of matches) {
        const sharedNames = sharedNamesByUrl.get(match.issueUrl) ?? [];
        if (!sharedNames.includes(names[nameIndex]))
          sharedNames.push(names[nameIndex]);
        sharedNamesByUrl.set(match.issueUrl, sharedNames);
      }
    }
    const candidates = item.candidates.map((candidate) => {
      const sharedNames = sharedNamesByUrl.get(candidate.issueUrl);
      return sharedNames === undefined
        ? candidate
        : { ...candidate, sharedNames };
    });
    const addedIssueUrls = new Set(
      candidates.map((candidate) => candidate.issueUrl),
    );
    const appendedCandidates: CandidateTask[] = [];
    const matchIndexes = matchesByName.map(() => 0);
    let added = true;
    while (added) {
      added = false;
      for (const [nameIndex, matches] of matchesByName.entries()) {
        while (
          matchIndexes[nameIndex] < matches.length &&
          addedIssueUrls.has(matches[matchIndexes[nameIndex]].issueUrl)
        )
          matchIndexes[nameIndex] += 1;
        if (matchIndexes[nameIndex] >= matches.length) continue;
        const match = matches[matchIndexes[nameIndex]];
        matchIndexes[nameIndex] += 1;
        addedIssueUrls.add(match.issueUrl);
        appendedCandidates.push({
          ...match,
          sharedNames: sharedNamesByUrl.get(match.issueUrl),
        });
        added =
          meetingNameOfInboundMessage(message) !== null ||
          appendedCandidates.length < INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE;
        if (!added) break;
      }
    }
    const meetingName = meetingNameOfInboundMessage(message);
    const meetingDate =
      meetingName === null ? null : occurrenceDateInSubjectOf(message.subject);
    const orderedAppendedCandidates =
      meetingName === null
        ? appendedCandidates
        : appendedCandidates
            .map((candidate, index) => ({ candidate, index }))
            .sort((left, right) => {
              const priority = (candidate: CandidateTask): number => {
                if (
                  meetingDate !== null &&
                  candidate.title.includes(meetingDate)
                )
                  return 0;
                if (
                  meetingName !== null &&
                  candidate.sharedNames?.some(
                    (name) =>
                      name.toLocaleLowerCase() ===
                      meetingName.toLocaleLowerCase(),
                  )
                )
                  return 1;
                return 2;
              };
              return (
                priority(left.candidate) - priority(right.candidate) ||
                left.index - right.index
              );
            })
            .map(({ candidate }) => candidate);
    return {
      item: {
        message: item.message,
        candidates: [...candidates, ...orderedAppendedCandidates],
      },
      usage: {
        inputTokens: extraction.inputTokens,
        outputTokens: extraction.outputTokens,
      },
    };
  }

  private async companyReadingsOf(
    names: readonly string[],
    model: string,
    usages: InboundTriageUsage[],
  ): Promise<Map<string, string[] | null>> {
    const missingNames = names.filter(
      (name) => !this.companyReadingCache.has(name),
    );
    for (
      let start = 0;
      start < missingNames.length;
      start += INBOUND_COMPANY_READING_BATCH_SIZE
    ) {
      const batch = missingNames.slice(
        start,
        start + INBOUND_COMPANY_READING_BATCH_SIZE,
      );
      const extraction = await this.dependencies.triageRepository.runTriage({
        model,
        prompt: buildInboundCompanyReadingPrompt(batch),
      });
      usages.push(usageOfRun(extraction));
      const readings = parseInboundCompanyReadings(extraction.rawText, batch);
      for (const name of batch)
        this.companyReadingCache.set(name, readings.get(name) ?? null);
    }
    return new Map(
      names.map((name) => [name, this.companyReadingCache.get(name) ?? null]),
    );
  }

  private async appendCompanyReadingCandidates(
    message: InboundMessage,
    project: InboundIngestProjectConfig,
    item: InboundTriageBatchItem,
    model: string,
  ): Promise<{
    item: InboundTriageBatchItem;
    usage: InboundTriageUsage | null;
  }> {
    if (
      !isCallNoticeInboundMessage(message) ||
      item.candidates.length >= INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE
    )
      return { item, usage: null };
    const taskRepository = this.dependencies.taskRepository;
    const usages: InboundTriageUsage[] = [];
    const transcriptNames = corporateNamesInTextOf(
      `${message.subject}\n${message.body}`,
    );
    const unmatchedTranscriptNames: string[] = [];
    const transcriptNameTasks: CandidateTask[] = [];
    const transcriptSharedNamesByUrl = new Map<string, string[]>();
    for (const name of transcriptNames) {
      const characterMatches = await taskRepository.searchOpenTasksMentioning(
        project,
        name,
        {
          includeTitle: true,
          includeComments: true,
          matchAsCounterpartyName: true,
        },
      );
      transcriptNameTasks.push(...characterMatches);
      const core = corporateNameCoreOf(name);
      for (const task of characterMatches) {
        const sharedNames = transcriptSharedNamesByUrl.get(task.issueUrl) ?? [];
        if (!sharedNames.includes(core)) sharedNames.push(core);
        transcriptSharedNamesByUrl.set(task.issueUrl, sharedNames);
      }
      if (characterMatches.length === 0) unmatchedTranscriptNames.push(core);
    }
    const transcriptCandidates = transcriptNameTasks.map((task) => ({
      ...task,
      sharedNames: transcriptSharedNamesByUrl.get(task.issueUrl),
    }));
    const baseCandidates = mergeCandidateTasks(
      item.candidates,
      transcriptCandidates,
    );
    if (unmatchedTranscriptNames.length === 0)
      return {
        item: {
          message: item.message,
          candidates: baseCandidates.slice(
            0,
            INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE,
          ),
        },
        usage: null,
      };
    if (taskRepository.listOpenBoardTasks === undefined)
      return { item, usage: null };
    const boardCorporateTasks =
      await taskRepository.listOpenBoardTasks(project);
    const coresByIssueUrl = new Map(
      boardCorporateTasks.map((task) => [
        task.issueUrl,
        corporateNameCoresInTextOf(
          [task.title, task.body ?? '', ...(task.commentBodies ?? [])].join(
            '\n',
          ),
        ),
      ]),
    );
    const boardCompanyNames = [
      ...new Set([...coresByIssueUrl.values()].flat()),
    ];
    if (boardCompanyNames.length > INBOUND_COMPANY_READING_BATCH_SIZE) {
      const shortlistedNames: string[] = [];
      for (let start = 0; start < boardCompanyNames.length; start += 2000) {
        const batch = boardCompanyNames.slice(start, start + 2000);
        const extraction = await this.dependencies.triageRepository.runTriage({
          model,
          prompt: buildInboundCompanyNameShortlistPrompt(
            unmatchedTranscriptNames,
            batch,
          ),
        });
        usages.push(usageOfRun(extraction));
        shortlistedNames.push(
          ...parseInboundCompanyNameShortlist(extraction.rawText, batch),
        );
      }
      const shortlistedNameSet = new Set(shortlistedNames);
      const readings = await this.companyReadingsOf(
        [...new Set([...unmatchedTranscriptNames, ...shortlistedNames])],
        model,
        usages,
      );
      const transcriptCoresByReadingKey = new Map<string, string[]>();
      for (const core of unmatchedTranscriptNames)
        for (const reading of readings.get(core) ?? []) {
          const cores =
            transcriptCoresByReadingKey.get(companyReadingKeyOf(reading)) ?? [];
          if (!cores.includes(core)) cores.push(core);
          transcriptCoresByReadingKey.set(companyReadingKeyOf(reading), cores);
        }
      return {
        item: {
          message: item.message,
          candidates: withCompanyNameMatches(
            baseCandidates,
            boardCorporateTasks,
            coresByIssueUrl,
            (core) =>
              shortlistedNameSet.has(core)
                ? [
                    ...new Set(
                      (readings.get(core) ?? []).flatMap(
                        (reading) =>
                          transcriptCoresByReadingKey.get(
                            companyReadingKeyOf(reading),
                          ) ?? [],
                      ),
                    ),
                  ]
                : [],
          ),
        },
        usage: sumTriageUsages(usages),
      };
    }
    const readings = await this.companyReadingsOf(
      [...new Set([...unmatchedTranscriptNames, ...boardCompanyNames])],
      model,
      usages,
    );
    const transcriptCoresByReadingKey = new Map<string, string[]>();
    for (const core of unmatchedTranscriptNames)
      for (const reading of readings.get(core) ?? []) {
        const cores =
          transcriptCoresByReadingKey.get(companyReadingKeyOf(reading)) ?? [];
        if (!cores.includes(core)) cores.push(core);
        transcriptCoresByReadingKey.set(companyReadingKeyOf(reading), cores);
      }
    return {
      item: {
        message: item.message,
        candidates: withCompanyNameMatches(
          baseCandidates,
          boardCorporateTasks,
          coresByIssueUrl,
          (core) => [
            ...new Set(
              (readings.get(core) ?? []).flatMap(
                (reading) =>
                  transcriptCoresByReadingKey.get(
                    companyReadingKeyOf(reading),
                  ) ?? [],
              ),
            ),
          ],
        ),
      },
      usage: sumTriageUsages(usages),
    };
  }

  private async openTasksOfCounterpartyOf(
    message: InboundMessage,
    project: InboundIngestProjectConfig,
    ownDomains: readonly string[],
    configuredPlatformDomains: readonly string[],
  ): Promise<CandidateTask[]> {
    const taskRepository = this.dependencies.taskRepository;
    const groups: CandidateTask[][] = [
      await taskRepository.searchOpenTasksRecordingConversation(
        project,
        message.conversationId,
      ),
    ];
    const isRelayedSender = isRelayedSenderMessage(message);
    if (
      taskRepository.searchOpenTasksRecordingSender !== undefined &&
      message.senderAddress.trim() !== '' &&
      !isRelayedSender &&
      !isNotificationPlatformSenderOf(message, configuredPlatformDomains) &&
      !isOwnDomainSenderOf(message, ownDomains) &&
      message.forwardedSmsOrigin === undefined
    )
      groups.push(
        withMatchedKey(
          await taskRepository.searchOpenTasksRecordingSender(
            project,
            message.senderAddress,
          ),
          message.senderAddress,
        ),
      );
    const senderSearchTerms =
      isRelayedSender ||
      isNotificationPlatformSenderOf(message, configuredPlatformDomains) ||
      isOwnDomainSenderOf(message, ownDomains)
        ? []
        : senderFollowUpSearchTermsOf(message);
    const namedCounterpartyTerms = namedSubjectCounterpartyTermsOf(message);
    const nameTerms = [...senderSearchTerms, ...namedCounterpartyTerms];
    const tasksMentioningTermInTitleOrBody = (
      tasks: CandidateTask[],
      term: string,
    ): CandidateTask[] => {
      const matches = (text: string): boolean =>
        /^\d+$/.test(term)
          ? new RegExp(`(?<!\\d)${term}(?!\\d)`).test(text)
          : text.includes(term);
      return tasks.filter((task) => {
        return (
          matches(task.title) || (task.body !== undefined && matches(task.body))
        );
      });
    };
    const nameTermTasks = await Promise.all(
      nameTerms.map(async (term) => ({
        term,
        tasks: await taskRepository.searchOpenTasksMentioning(project, term, {
          includeTitle: true,
          includeComments: true,
          matchAsCounterpartyName: true,
        }),
      })),
    );
    groups.push(
      ...nameTermTasks.map(({ term, tasks }) =>
        withMatchedKey(tasksMentioningTermInTitleOrBody(tasks, term), term),
      ),
    );
    const caseNumberTasks = await Promise.all(
      caseNumberSearchTermsOf(message).map(async (term) => ({
        term,
        tasks: await taskRepository.searchOpenTasksMentioning(project, term, {
          includeTitle: true,
          includeComments: true,
        }),
      })),
    );
    groups.push(
      ...caseNumberTasks.map(({ term, tasks }) =>
        withMatchedKey(tasksMentioningTermInTitleOrBody(tasks, term), term),
      ),
    );
    const callerPhoneTerm = callerPhoneNumberSearchTermOf(message);
    if (callerPhoneTerm !== null)
      groups.push(
        withMatchedKey(
          await taskRepository.searchOpenTasksMentioning(
            project,
            callerPhoneTerm,
            {
              includeTitle: true,
              includeComments: true,
            },
          ),
          callerPhoneTerm,
        ),
      );
    const domainTerm = isRelayedSender
      ? null
      : counterpartyDomainSearchTermOf(
          message,
          ownDomains,
          configuredPlatformDomains,
        );
    if (domainTerm !== null)
      groups.push(
        withMatchedKey(
          tasksMentioningTermInTitleOrBody(
            await taskRepository.searchOpenTasksMentioning(
              project,
              domainTerm,
              {
                includeTitle: true,
                includeComments: true,
              },
            ),
            domainTerm,
          ),
          domainTerm,
        ),
      );
    return mergeCandidateTasks(...groups);
  }

  private async candidatesOf(
    message: InboundMessage,
    project: InboundIngestProjectConfig,
    ownMailboxDomains: readonly string[],
    counterpartyKeyRules: InboundCounterpartyKeyRules,
  ): Promise<InboundCandidateResult> {
    const terms = candidateSearchTermsOf(message);
    const isCallNotice = isCallNoticeInboundMessage(message);
    const trackerKey = trackerKeyOf(message);
    const isDeliveryFailure = isDeliveryFailureInboundMessage(message);
    const lacksThreadReplyHeader =
      lacksThreadReplyHeaderInboundMessage(message);
    const identifiers = platformIdentifierTermsOf(message);
    const sentMessagesForTrustedThread =
      message.channel === 'gmail' &&
      lacksThreadReplyHeader &&
      (message.autoSubmitted === undefined ||
        message.autoSubmitted.toLowerCase() === 'no') &&
      this.dependencies.taskRepository.taskRecordsConversation !== undefined &&
      this.dependencies.sentMessagesOfThread !== undefined
        ? await this.dependencies.sentMessagesOfThread(message.conversationId)
        : undefined;
    const trustedSentThreadMessage =
      sentMessagesForTrustedThread !== undefined &&
      sentMessagesForTrustedThread.length > 0;
    const excludesUntrustedThreadMatches =
      lacksThreadReplyHeader &&
      trackerKey === null &&
      (sentMessagesForTrustedThread === undefined ||
        sentMessagesForTrustedThread.length === 0);
    const occurrenceDateCandidatesOf = (
      tasks: CandidateTask[],
    ): CandidateTask[] =>
      tasks.filter((task) =>
        isCandidateForInboundOccurrenceDate(message, task),
      );
    const conversationOccurrenceDateCandidatesOf = (
      tasks: CandidateTask[],
    ): CandidateTask[] =>
      tasks.filter((task) =>
        isConversationCandidateForInboundOccurrenceDate(message, task),
      );
    const subjectPlatformIdentifierTerms =
      subjectPlatformIdentifierTermsOf(message);
    const sentRecordTasks = conversationOccurrenceDateCandidatesOf(
      eligibleCandidatesOf(
        trackerKey,
        await this.sentRecordTasksOf(
          message,
          project,
          sentMessagesForTrustedThread,
        ),
      ),
    ).filter(
      (task) =>
        !excludesUntrustedThreadMatches ||
        identifiers.some(
          (identifier) => task.body?.includes(identifier) === true,
        ),
    );
    const counterpartyKeys = counterpartyKeysOfInboundMessage(
      message,
      ownMailboxDomains,
      counterpartyKeyRules,
    );
    const counterpartyTasks: CounterpartyRecordTask[] =
      counterpartyKeys.length > 0 &&
      this.dependencies.taskRepository
        .searchOpenTasksRecordingCounterpartyKeys !== undefined
        ? await this.dependencies.taskRepository.searchOpenTasksRecordingCounterpartyKeys(
            {
              taskRepository: project.taskRepository,
              projectUrl: project.projectUrl,
            },
            counterpartyKeys,
            ownMailboxDomains,
            counterpartyKeyRules,
          )
        : [];
    const recordedCounterpartyTasks = counterpartyTasks.filter(
      (task) => (task.recordedCounterpartyKeys?.length ?? 0) > 0,
    );
    const unrecordedCounterpartyUrls = counterpartyTasks
      .filter(
        (task) =>
          task.recordedCounterpartyKeys === undefined &&
          (task.body === undefined ||
            counterpartyKeysInRecordText(
              task.body,
              ownMailboxDomains,
              counterpartyKeyRules,
            ).length > 0),
      )
      .map((task) => task.issueUrl);
    const hasRegularRecordedCounterpartyTask = recordedCounterpartyTasks.some(
      (task) => !task.labels?.includes('story'),
    );
    const storyCounterpartyUrlsToExclude = new Set(
      hasRegularRecordedCounterpartyTask
        ? recordedCounterpartyTasks
            .filter((task) => task.labels?.includes('story'))
            .map((task) => task.issueUrl)
        : [],
    );
    const ownerSelectableRecordedCounterpartyTasks =
      recordedCounterpartyTasks.filter(
        (task) => !storyCounterpartyUrlsToExclude.has(task.issueUrl),
      );
    const counterpartyOwnerUrls = [
      ...new Set([
        ...unrecordedCounterpartyUrls,
        ...counterpartyRecordOwnerIssueUrls(
          message,
          ownerSelectableRecordedCounterpartyTasks,
          ownMailboxDomains,
          counterpartyKeyRules,
        ),
      ]),
    ].sort();
    const rankedCounterpartyRecords = counterpartyRecordCandidatesOf(
      message,
      recordedCounterpartyTasks,
      ownMailboxDomains,
      counterpartyKeyRules,
    );
    const rankedCounterpartyIssueUrls = new Set(
      rankedCounterpartyRecords.map((candidate) => candidate.issueUrl),
    );
    const rankedCounterpartyCandidates: CandidateTask[] =
      rankedCounterpartyRecords.flatMap((candidate) => {
        const task = counterpartyTasks.find(
          (counterpartyTask) =>
            counterpartyTask.issueUrl === candidate.issueUrl,
        );
        return task === undefined
          ? []
          : [
              {
                issueUrl: task.issueUrl,
                title: task.title ?? '',
                counterpartySendRecordRank: candidate.sendRecordRank,
                ...(task.labels === undefined ? {} : { labels: task.labels }),
              },
            ];
      });
    const candidateLimitApplied = (tasks: CandidateTask[]): CandidateTask[] => {
      const ranked = tasks.filter(
        (task) => task.counterpartySendRecordRank !== undefined,
      );
      const unranked = tasks.filter(
        (task) => task.counterpartySendRecordRank === undefined,
      );
      return [
        ...ranked,
        ...unranked.slice(
          0,
          Math.max(
            0,
            INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE - ranked.length,
          ),
        ),
      ];
    };
    const counterpartyCandidates: CandidateTask[] = counterpartyTasks
      .filter(
        (task) =>
          counterpartyOwnerUrls.includes(task.issueUrl) &&
          !rankedCounterpartyIssueUrls.has(task.issueUrl),
      )
      .map((task) => ({
        issueUrl: task.issueUrl,
        title: task.title ?? '',
        ...(task.labels === undefined ? {} : { labels: task.labels }),
      }));
    const filteredCounterpartyCandidates = counterpartyCandidates.filter(
      (candidate) => !storyCounterpartyUrlsToExclude.has(candidate.issueUrl),
    );
    const counterpartyCandidateUrls = counterpartyOwnerUrls.filter(
      (issueUrl) => !storyCounterpartyUrlsToExclude.has(issueUrl),
    );
    const hasConflictingSentRecordOwner = sentRecordTasks.some(
      (task) => task.issueUrl !== counterpartyCandidateUrls[0],
    );
    if (
      counterpartyCandidateUrls.length === 1 &&
      !hasConflictingSentRecordOwner &&
      message.forwardedSmsOrigin === undefined
    ) {
      const issueUrl = counterpartyCandidateUrls[0];
      const task = filteredCounterpartyCandidates.find(
        (candidate) => candidate.issueUrl === issueUrl,
      );
      if (task !== undefined)
        return {
          item: { message, candidates: [task] },
          singleThreadMatchUrl: issueUrl,
          singleThreadMatchIsActual: true,
          trustedSentThreadMatch: true,
          phoneMatchUrls: [],
          sentRecordTasks,
          rankedCounterpartyTasks: rankedCounterpartyCandidates,
          trustedCounterpartyOwnerUrl: issueUrl,
        };
    }
    const rootSentRecordTasks = conversationOccurrenceDateCandidatesOf(
      eligibleCandidatesOf(
        trackerKey,
        await this.rootSentRecordTasksOf(
          message,
          project,
          sentMessagesForTrustedThread,
        ),
      ),
    );
    const keyTermIssueUrls = new Set<string>();
    const isKeySenderAddress =
      message.senderAddress.trim() !== '' &&
      !isRoleSenderAddress(message.senderAddress) &&
      !isBulkSenderMessage(message) &&
      !isAutomaticSenderAddress(message.senderAddress) &&
      !isRelayedSenderMessage(message) &&
      !ownMailboxDomains.some(
        (domain) =>
          domain.toLowerCase() ===
          message.senderAddress.split('@').at(-1)?.toLowerCase(),
      );
    const isCorporateName = (term: string): boolean =>
      /(?:株式会社|有限会社|合同会社)/.test(term);
    const displayNameSenderTerms = new Set(
      senderFollowUpSearchTermsOf(message).filter(
        (term) => term !== message.senderAddress && !isCorporateName(term),
      ),
    );
    const displayNameSenderIssueUrls = new Set<string>();
    const displayNameSenderSearchEnabled =
      !isBulkSenderMessage(message) &&
      !isAutomaticSenderAddress(message.senderAddress) &&
      !isRelayedSenderMessage(message);
    const leadingSubjectOrganisation = message.subject.match(
      /^(?:【([^】]*)】|\[([^\]]*)\])/,
    );
    const keySearchTerm = (term: string): boolean => {
      if (term === trackerKey || term === firstPhoneNumberOf(message))
        return true;
      if (platformIdentifierTermsOf(message).includes(term)) return true;
      if (term.toLowerCase() === message.senderAddress.toLowerCase())
        return (
          isKeySenderAddress ||
          (isRoleSenderAddress(message.senderAddress) &&
            !isBulkSenderMessage(message) &&
            !isAutomaticSenderAddress(message.senderAddress) &&
            !isRelayedSenderMessage(message))
        );
      if (isCorporateName(term)) return true;
      if (displayNameSenderTerms.has(term)) return false;
      if (
        leadingSubjectOrganisation !== null &&
        term ===
          (leadingSubjectOrganisation[1] ?? leadingSubjectOrganisation[2])
      )
        return true;
      return false;
    };
    const markKeyTermCandidates = (
      tasks: readonly CandidateTask[],
      term: string,
    ): CandidateTask[] => {
      if (displayNameSenderTerms.has(term)) {
        if (displayNameSenderSearchEnabled)
          for (const task of tasks)
            displayNameSenderIssueUrls.add(task.issueUrl);
      } else if (keySearchTerm(term))
        for (const task of tasks) keyTermIssueUrls.add(task.issueUrl);
      return [...tasks];
    };
    const trackerKeyMatches = async (): Promise<CandidateTask[]> =>
      isDeliveryFailure || trackerKey === null
        ? []
        : markKeyTermCandidates(
            withMatchedKey(
              await this.dependencies.taskRepository.searchOpenTasksMentioning(
                project,
                trackerKey,
                { includeTitle: true },
              ),
              trackerKey,
            ),
            trackerKey,
          );
    const bodyOnlyPlatformIdentifierTerms = identifiers.filter(
      (identifier) => !subjectPlatformIdentifierTerms.includes(identifier),
    );
    let identifierMatchesCache: {
      subject: CandidateTask[];
      body: CandidateTask[];
    } | null = null;
    const identifierMatches = async (): Promise<{
      subject: CandidateTask[];
      body: CandidateTask[];
    }> => {
      if (identifierMatchesCache !== null) return identifierMatchesCache;
      const searchIdentifiers = async (
        termsToSearch: string[],
      ): Promise<CandidateTask[]> => {
        if (isDeliveryFailure || termsToSearch.length === 0) return [];
        if (
          this.dependencies.taskRepository.searchOpenTasksMentioningAny ===
          undefined
        )
          return (
            await Promise.all(
              termsToSearch.map((identifier) =>
                this.dependencies.taskRepository.searchOpenTasksMentioning(
                  project,
                  identifier,
                  {
                    includeComments: true,
                    includeInboundWrittenComments: true,
                  },
                ),
              ),
            )
          ).flat();
        return this.dependencies.taskRepository.searchOpenTasksMentioningAny(
          project,
          termsToSearch,
          {
            includeComments: true,
            includeInboundWrittenComments: true,
          },
        );
      };
      identifierMatchesCache = {
        subject: await searchIdentifiers(subjectPlatformIdentifierTerms),
        body: await searchIdentifiers(bodyOnlyPlatformIdentifierTerms),
      };
      return identifierMatchesCache;
    };
    const identifierCandidates = async (): Promise<CandidateTask[]> => {
      const matches = await identifierMatches();
      for (const task of [...matches.subject, ...matches.body])
        keyTermIssueUrls.add(task.issueUrl);
      return eligibleCandidatesOf(
        trackerKey,
        await conversationScopedCandidatesOf(
          mergeCandidateTasks(
            conversationOccurrenceDateCandidatesOf(matches.subject),
            occurrenceDateCandidatesOf(matches.body),
          ),
        ),
      );
    };

    const counterpartyMatches = async (): Promise<CandidateTask[]> => {
      if (isDeliveryFailure || terms.counterpartyTerm === null) return [];
      return markKeyTermCandidates(
        withMatchedKey(
          await this.dependencies.taskRepository.searchOpenTasksMentioning(
            project,
            terms.counterpartyTerm,
          ),
          terms.counterpartyTerm,
        ),
        terms.counterpartyTerm,
      );
    };

    let extraTermMatchesCache: CandidateTask[] | null = null;
    const extraTermMatches = async (): Promise<CandidateTask[]> => {
      if (extraTermMatchesCache !== null) return extraTermMatchesCache;
      if (isDeliveryFailure || terms.extraTerm === null)
        extraTermMatchesCache = [];
      else if (isCallNotice)
        extraTermMatchesCache = markKeyTermCandidates(
          withMatchedKey(
            await this.dependencies.taskRepository.searchOpenTasksMentioning(
              project,
              terms.extraTerm,
              {
                includeComments: true,
                includeInboundWrittenComments: true,
              },
            ),
            terms.extraTerm,
          ),
          terms.extraTerm,
        );
      else
        extraTermMatchesCache = markKeyTermCandidates(
          withMatchedKey(
            await this.dependencies.taskRepository.searchOpenTasksMentioning(
              project,
              terms.extraTerm,
            ),
            terms.extraTerm,
          ),
          terms.extraTerm,
        );
      return extraTermMatchesCache;
    };
    const conversationKey =
      message.channel === 'chat'
        ? (terms.conversationId?.match(/^spaces\/[^/]+/)?.[0] ?? null)
        : null;
    const conversationScopedCandidatesOf = async (
      tasks: CandidateTask[],
    ): Promise<CandidateTask[]> => {
      if (message.channel !== 'chat') return tasks;
      if (conversationKey === null) return [];
      const taskRepository = this.dependencies.taskRepository;
      if (taskRepository.taskRecordsConversation === undefined) return [];
      const matchingTasks: CandidateTask[] = [];
      for (const task of tasks)
        if (
          await taskRepository.taskRecordsConversation(
            { ...task, matchedKeys: undefined },
            conversationKey,
          )
        )
          matchingTasks.push(task);
      return matchingTasks;
    };
    const senderFollowUpCandidates = async (): Promise<CandidateTask[]> => {
      if (message.forwardedSmsOrigin !== undefined) return [];
      const taskRepository = this.dependencies.taskRepository;
      const nextActionRepository = this.dependencies.nextActionRepository;
      if (nextActionRepository?.findIssueUrlsWithNextActionSet === undefined) {
        if (
          message.channel !== 'gmail' ||
          message.senderDisplayName === null ||
          message.senderDisplayName.trim() === '' ||
          message.senderAddress.trim() === ''
        )
          return [];
        const senderAddressTasks = markKeyTermCandidates(
          await (taskRepository.searchOpenTasksRecordingSender === undefined
            ? taskRepository.searchOpenTasksMentioning(
                project,
                message.senderAddress,
                { includeComments: true },
              )
            : taskRepository.searchOpenTasksRecordingSender(
                project,
                message.senderAddress,
              )),
          message.senderAddress,
        );
        const senderTermTasks = await Promise.all(
          senderFollowUpSearchTermsOf(message).map(async (term) =>
            markKeyTermCandidates(
              await taskRepository.searchOpenTasksMentioning(project, term, {
                includeComments: true,
              }),
              term,
            ),
          ),
        );
        return mergeCandidateTasks(senderAddressTasks, ...senderTermTasks);
      }
      try {
        const senderSearchTerms = senderFollowUpSearchTermsOf(message);
        const senderTaskGroups: CandidateTask[][] = [];
        if (
          taskRepository.searchOpenTasksRecordingSender !== undefined &&
          message.senderAddress.trim() !== ''
        )
          senderTaskGroups.push(
            markKeyTermCandidates(
              await taskRepository.searchOpenTasksRecordingSender(
                project,
                message.senderAddress,
              ),
              message.senderAddress,
            ),
          );
        senderTaskGroups.push(
          ...(await Promise.all(
            senderSearchTerms.map((term) =>
              taskRepository
                .searchOpenTasksMentioning(project, term, {
                  includeComments: true,
                })
                .then((tasks) => markKeyTermCandidates(tasks, term)),
            ),
          )),
        );
        const senderTasks = mergeCandidateTasks(...senderTaskGroups);
        const waitingFollowUpTerms = [
          ...namedSubjectCounterpartyTermsOf(message),
          ...subjectPlatformIdentifierTermsOf(message),
        ];
        const subjectCounterpartyTasks = (
          await Promise.all(
            waitingFollowUpTerms.map((term) =>
              taskRepository.searchOpenTasksMentioning(project, term, {
                includeTitle: true,
                includeComments: true,
                matchAsCounterpartyName: true,
              }),
            ),
          )
        ).flat();
        const subjectCounterpartyIssueUrls = new Set(
          subjectCounterpartyTasks.map((task) => task.issueUrl),
        );
        const followUpTasks = mergeCandidateTasks(
          senderTasks,
          subjectCounterpartyTasks,
        );
        if (followUpTasks.length === 0) return [];
        const waitingIssueUrls =
          await nextActionRepository.findIssueUrlsWithNextActionSet(
            followUpTasks.map((task) => task.issueUrl),
          );
        const waitingIssueUrlsSet = new Set(waitingIssueUrls);
        const waitingSenderTasks = followUpTasks.filter((task) =>
          waitingIssueUrlsSet.has(task.issueUrl),
        );
        for (const task of waitingSenderTasks)
          if (displayNameSenderIssueUrls.has(task.issueUrl))
            keyTermIssueUrls.add(task.issueUrl);
        const eligibleWaitingSenderTasks = eligibleCandidatesOf(
          trackerKey,
          waitingSenderTasks,
        );
        const conversationScopedWaitingSenderTasks =
          await conversationScopedCandidatesOf(eligibleWaitingSenderTasks);
        return conversationScopedWaitingSenderTasks.map((task) =>
          subjectCounterpartyIssueUrls.has(task.issueUrl)
            ? { ...task, waitsForCounterpartyFollowUp: true }
            : { ...task, waitsForSenderFollowUp: true },
        );
      } catch (error) {
        this.dependencies.errorSink?.(error);
        throw error;
      }
    };
    const recordingConversationTasks =
      terms.conversationId === null
        ? []
        : await this.dependencies.taskRepository.searchOpenTasksRecordingConversation(
            project,
            terms.conversationId,
          );
    const sameItemTasks = async (): Promise<CandidateTask[]> => {
      const itemKeys = inboundSameItemKeysOf(message.body);
      if (itemKeys.length === 0 || isDeliveryFailure) return [];
      return mergeCandidateTasks(
        ...(await Promise.all(
          itemKeys.map((itemKey) =>
            this.dependencies.taskRepository.searchOpenTasksMentioning(
              project,
              itemKey,
              { includeComments: true, includeInboundWrittenComments: true },
            ),
          ),
        )),
      );
    };
    const originalThreadId = isDeliveryFailure
      ? await (async (): Promise<string | null> => {
          const originalMessageId = originalMessageIdOfDeliveryFailure(
            `${message.body}\n${message.originalHeaderText ?? ''}`,
          );
          return originalMessageId === null
            ? null
            : this.dependencies.threadIdOfRfcMessageId(originalMessageId);
        })()
      : null;
    const originalRecordingConversationTasks =
      originalThreadId === null
        ? []
        : await this.dependencies.taskRepository.searchOpenTasksRecordingConversation(
            project,
            originalThreadId,
          );
    const chatSpaceRecordingTasks = async (): Promise<CandidateTask[]> => {
      if (message.channel !== 'gmail' || message.chatSpaceName === undefined)
        return [];
      const chatSpaceName = message.chatSpaceName;
      const mentionedTasks =
        await this.dependencies.taskRepository.searchOpenTasksMentioning(
          project,
          chatSpaceName,
        );
      const matchingMentionedTasks: CandidateTask[] = [];
      for (const task of mentionedTasks) {
        const bodyMatches = chatSpaceRecordedInTaskBody(
          task.body ?? '',
          chatSpaceName,
        );
        const structuredRecord =
          this.dependencies.taskRepository.taskRecordsConversation === undefined
            ? false
            : await this.dependencies.taskRepository.taskRecordsConversation(
                { ...task, matchedKeys: undefined },
                chatSpaceName,
              );
        if (bodyMatches || structuredRecord) matchingMentionedTasks.push(task);
      }
      return eligibleCandidatesOf(
        trackerKey,
        mergeCandidateTasks(
          matchingMentionedTasks,
          await this.dependencies.taskRepository.searchOpenTasksRecordingConversation(
            project,
            chatSpaceName,
          ),
        ),
      );
    };
    const recordingThreadTasks = mergeCandidateTasks(
      message.channel === 'chat'
        ? await conversationScopedCandidatesOf(
            eligibleCandidatesOf(
              trackerKey,
              mergeCandidateTasks(
                recordingConversationTasks,
                originalRecordingConversationTasks,
              ),
            ),
          )
        : eligibleCandidatesOf(
            trackerKey,
            mergeCandidateTasks(
              recordingConversationTasks,
              originalRecordingConversationTasks,
            ),
          ),
      await chatSpaceRecordingTasks(),
    );
    const threadMatched = recordingThreadTasks.filter(
      (task) => !isThreadMatchWithDifferentPlatformIdentifiers(message, task),
    );
    const filteredRecordingThreadTasks =
      conversationOccurrenceDateCandidatesOf(threadMatched);
    if (
      !excludesUntrustedThreadMatches &&
      filteredRecordingThreadTasks.length >=
        INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE
    )
      return {
        item: {
          message,
          candidates: candidateLimitApplied([
            ...rankedCounterpartyCandidates,
            ...filteredRecordingThreadTasks.filter(
              (task) => !rankedCounterpartyIssueUrls.has(task.issueUrl),
            ),
          ]),
        },
        singleThreadMatchUrl: null,
        singleThreadMatchIsActual: false,
        trustedSentThreadMatch: false,
        phoneMatchUrls: [],
        sentRecordTasks,
        rankedCounterpartyTasks: rankedCounterpartyCandidates,
      };
    const threadMatchedWithRootSentRecords = mergeCandidateTasks(
      threadMatched,
      rootSentRecordTasks.filter(
        (task) => !isThreadMatchWithDifferentPlatformIdentifiers(message, task),
      ),
    );
    let filteredThreadMatched = conversationOccurrenceDateCandidatesOf(
      threadMatchedWithRootSentRecords,
    );
    const sameItemMatchedTasks = await sameItemTasks();
    let initialCandidates = mergeCandidateTasks(
      rankedCounterpartyCandidates,
      filteredThreadMatched,
      sentRecordTasks,
      counterpartyCandidates,
      sameItemMatchedTasks,
    );
    if (
      !excludesUntrustedThreadMatches &&
      initialCandidates.length >= INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE
    )
      return {
        item: {
          message,
          candidates: candidateLimitApplied(initialCandidates),
        },
        singleThreadMatchUrl: null,
        singleThreadMatchIsActual: false,
        trustedSentThreadMatch: false,
        phoneMatchUrls: [],
        sentRecordTasks,
        rankedCounterpartyTasks: rankedCounterpartyCandidates,
      };
    const identifierMatchedTasks = mergeCandidateTasks(
      await identifierCandidates(),
    );
    if (lacksThreadReplyHeader && identifierMatchedTasks.length === 0)
      identifierMatchedTasks.push(
        ...threadMatchedWithRootSentRecords.filter((task) =>
          identifiers.some((identifier) => task.body?.includes(identifier)),
        ),
      );
    const identifierMatchedIssueUrls = new Set(
      identifierMatchedTasks.map((task) => task.issueUrl),
    );
    const trustedThreadIssueUrls = new Set([
      ...identifierMatchedIssueUrls,
      ...threadMatchedWithRootSentRecords
        .filter((task) =>
          taskBodyRecordsConversationAndSender(task.body ?? null, message),
        )
        .map((task) => task.issueUrl),
    ]);
    const trustedThreadMatched = excludesUntrustedThreadMatches
      ? threadMatchedWithRootSentRecords.filter((task) =>
          trustedThreadIssueUrls.has(task.issueUrl),
        )
      : threadMatchedWithRootSentRecords;
    filteredThreadMatched =
      conversationOccurrenceDateCandidatesOf(trustedThreadMatched);
    initialCandidates = mergeCandidateTasks(
      rankedCounterpartyCandidates,
      filteredThreadMatched,
      sentRecordTasks,
      counterpartyCandidates,
      sameItemMatchedTasks,
    );
    const recipientRecordOwnerTask = uniqueRecipientRecordOwnerTaskOf(
      message,
      sentRecordTasks,
      identifierMatchedTasks,
      filteredThreadMatched,
    );
    if (
      recipientRecordOwnerTask !== null &&
      counterpartyCandidateUrls.length === 0
    )
      return {
        item: { message, candidates: [recipientRecordOwnerTask] },
        singleThreadMatchUrl: recipientRecordOwnerTask.issueUrl,
        singleThreadMatchIsActual: true,
        trustedSentThreadMatch: true,
        phoneMatchUrls: [],
        sentRecordTasks,
        rankedCounterpartyTasks: rankedCounterpartyCandidates,
      };
    if (initialCandidates.length >= INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE)
      return {
        item: {
          message,
          candidates: candidateLimitApplied(initialCandidates),
        },
        singleThreadMatchUrl: null,
        singleThreadMatchIsActual: false,
        trustedSentThreadMatch: false,
        phoneMatchUrls: [],
        sentRecordTasks,
        rankedCounterpartyTasks: rankedCounterpartyCandidates,
      };
    const identifierMatch =
      identifierMatchedTasks.length === 1 ? identifierMatchedTasks[0] : null;
    const extraTermMatchedTasks =
      message.channel === 'chat'
        ? []
        : mergeCandidateTasks(
            await conversationScopedCandidatesOf(
              occurrenceDateCandidatesOf(await extraTermMatches()),
            ).then((tasks) => eligibleCandidatesOf(trackerKey, tasks)),
          );
    const match = findSingleThreadMatchedTask(message, filteredThreadMatched);
    if (
      match.kind === 'singleThreadMatch' &&
      identifierMatch === null &&
      (!isCallNotice || extraTermMatchedTasks.length === 0)
    )
      return {
        item: { message, candidates: [match.task] },
        singleThreadMatchUrl: match.task.issueUrl,
        singleThreadMatchIsActual: true,
        trustedSentThreadMatch: trustedSentThreadMessage,
        phoneMatchUrls: [],
        sentRecordTasks,
        rankedCounterpartyTasks: rankedCounterpartyCandidates,
      };
    const candidates = mergeCandidateTasks(
      rankedCounterpartyCandidates,
      filteredThreadMatched,
      sentRecordTasks,
      counterpartyCandidates,
      sameItemMatchedTasks,
    );
    const takenIssueUrls = new Set(candidates.map((task) => task.issueUrl));
    const excludeUntrustedThreadMatches = (tasks: CandidateTask[]) =>
      tasks.filter(
        (task) =>
          !excludesUntrustedThreadMatches ||
          !threadMatched.some(
            (threadTask) =>
              threadTask.issueUrl === task.issueUrl &&
              !trustedThreadIssueUrls.has(threadTask.issueUrl),
          ),
      );
    const searchGroups: readonly (() => Promise<CandidateTask[]>)[] = [
      senderFollowUpCandidates,
      async () =>
        excludeUntrustedThreadMatches(
          conversationOccurrenceDateCandidatesOf(
            eligibleCandidatesOf(trackerKey, await trackerKeyMatches()),
          ),
        ),
      async () =>
        excludeUntrustedThreadMatches(
          eligibleCandidatesOf(trackerKey, await identifierCandidates()),
        ),
      async () =>
        excludeUntrustedThreadMatches(
          eligibleCandidatesOf(
            trackerKey,
            await conversationScopedCandidatesOf(
              occurrenceDateCandidatesOf(await counterpartyMatches()),
            ),
          ),
        ),
      async () =>
        excludeUntrustedThreadMatches(
          eligibleCandidatesOf(
            trackerKey,
            await conversationScopedCandidatesOf(
              occurrenceDateCandidatesOf(await extraTermMatches()),
            ),
          ),
        ),
    ];
    const evidenceIssueUrls = new Set([
      ...sameItemMatchedTasks.map((task) => task.issueUrl),
      ...filteredThreadMatched.map((task) => task.issueUrl),
      ...initialCandidates.map((task) => task.issueUrl),
    ]);
    const gatedSearchGroupCandidates = async (
      tasks: CandidateTask[],
    ): Promise<CandidateTask[]> => {
      if (message.channel !== 'gmail') return tasks;
      const taskRepository = this.dependencies.taskRepository;
      const gatedTasks: CandidateTask[] = [];
      for (const task of tasks) {
        if (
          keyTermIssueUrls.has(task.issueUrl) ||
          evidenceIssueUrls.has(task.issueUrl)
        ) {
          gatedTasks.push(task);
          continue;
        }
        const candidateTaskText = {
          issueUrl: task.issueUrl,
          title: task.title,
          body: task.body ?? '',
          inboundWrittenComments: [],
          otherComments: [],
        } as const;
        if (
          isInboundTaskTextMentioningCounterparty(
            message,
            candidateTaskText,
            ownMailboxDomains,
            counterpartyKeyRules,
          )
        ) {
          gatedTasks.push(task);
          continue;
        }
        if (taskRepository.findTaskTextByIssueUrl === undefined) continue;
        const taskText = await taskRepository.findTaskTextByIssueUrl(
          task.issueUrl,
        );
        if (
          taskText !== null &&
          isInboundTaskTextMentioningCounterparty(
            message,
            taskText,
            ownMailboxDomains,
            counterpartyKeyRules,
          )
        )
          gatedTasks.push(task);
      }
      return gatedTasks;
    };
    const groupIndexes = searchGroups.map(() => 0);
    const loadedGroups: (CandidateTask[] | null)[] = searchGroups.map(
      () => null,
    );
    while (candidates.length < INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE) {
      let added = false;
      for (const [groupIndex, loadGroup] of searchGroups.entries()) {
        if (loadedGroups[groupIndex] === null)
          loadedGroups[groupIndex] = await gatedSearchGroupCandidates(
            await loadGroup(),
          );
        const group = loadedGroups[groupIndex] ?? [];
        while (
          groupIndexes[groupIndex] < group.length &&
          takenIssueUrls.has(group[groupIndexes[groupIndex]].issueUrl)
        )
          groupIndexes[groupIndex] += 1;
        if (groupIndexes[groupIndex] >= group.length) continue;
        const task = group[groupIndexes[groupIndex]];
        groupIndexes[groupIndex] += 1;
        takenIssueUrls.add(task.issueUrl);
        candidates.push(task);
        added = true;
        if (candidates.length === INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE)
          break;
      }
      if (!added) break;
    }
    return {
      item: {
        message,
        candidates,
      },
      singleThreadMatchUrl:
        identifierMatch !== null &&
        !isThreadMatchWithDifferentPlatformIdentifiers(message, identifierMatch)
          ? identifierMatch.issueUrl
          : match.kind === 'singleThreadMatch'
            ? match.task.issueUrl
            : null,
      singleThreadMatchIsActual: match.kind === 'singleThreadMatch',
      trustedSentThreadMatch:
        trustedSentThreadMessage && match.kind === 'singleThreadMatch',
      phoneMatchUrls: isCallNotice
        ? extraTermMatchedTasks.map((task) => task.issueUrl)
        : [],
      sentRecordTasks,
      rankedCounterpartyTasks: rankedCounterpartyCandidates,
    };
  }

  private async sameItemIssueUrlOf(
    searchScope: InboundTaskSearchScope,
    message: InboundMessage,
  ): Promise<string | undefined> {
    for (const itemKey of inboundSameItemKeysOf(message.body)) {
      const searched =
        (await this.dependencies.taskRepository.searchOpenTasksMentioning(
          searchScope,
          itemKey,
          { includeComments: true, includeInboundWrittenComments: true },
        )) ?? [];
      if (searched.length > 0) return searched[0].issueUrl;
    }
    return undefined;
  }

  private async triageAndAct(
    input: {
      project: InboundIngestProjectConfig;
      triageModel: string;
      criteriaText: string;
      onBeforeProcessedMark?: (
        messageKey: string,
        outcomes: readonly InboundMessageOutcome[],
      ) => void | Promise<void>;
      onAlreadyProcessed?: (messageKey: string) => void | Promise<void>;
      onRateLimited?: (
        message: InboundMessage,
        judgement: InboundTriageJudgement,
        sentRecordTasks: CandidateTask[],
      ) => Promise<void>;
    },
    aiItems: InboundTriageBatchItem[],
    outcomes: InboundMessageOutcome[],
    triageUsages: InboundTriageUsage[],
    createdBySameMatter: Map<string, CandidateTask>,
    createdByIdenticalMessage: Map<string, CandidateTask>,
    threadTaskByMessageKey: Map<string, string>,
    threadMatchIsActualByMessageKey: Map<string, boolean>,
    trustedSentThreadMatchByMessageKey: Map<string, boolean>,
    phoneTaskUrlsByMessageKey: Map<string, string[]>,
    sentRecordTasksByMessageKey: Map<string, CandidateTask[]>,
    rankedCounterpartyTasksByMessageKey: Map<string, CandidateTask[]>,
    ownerReplyTaskUrlByThread: Map<string, string>,
    reserveNewTask: () => boolean,
    releaseNewTaskReservation?: () => void,
    threadAnswerMessageKeys: Set<string> = new Set(),
    notifyMessageSucceeded: (messageKey: string) => void = () => undefined,
    onTriageStarted: (messageKeys: string[]) => void = () => undefined,
    onTriageEnded: (messageKeys: string[]) => void = () => undefined,
    onGithubWritten?: (messageKey: string) => void,
    skipUnjudgedRetry = false,
    acquireGithubTurn?: () => Promise<() => void>,
    recentInboundTasks: CandidateTask[] = [],
    sameEventTaskUrlByMessageId: Map<string, string> = new Map(),
    taskUrlByRecordKey: Map<string, string> = new Map(),
    awaitEarlierBatches: () => Promise<void> = async () => undefined,
    gateWorkNeededByMessageKey: Map<string, boolean | null> = new Map(),
    triageCategoryBeforeWorkNeedByKey: Map<
      string,
      'ignore' | 'record'
    > = new Map(),
  ): Promise<void> {
    const state = this.dependencies.processedStateRepository;
    const eligibleRecentInboundTasksOf = (): CandidateTask[] =>
      recentInboundTasks.filter((task) =>
        aiItems.some((item) => {
          const conversationLabel = `Conversation id: ${item.message.conversationId}`;
          const channelLabel = `Channel: ${item.message.channel}`;
          const isSameConversation =
            item.message.conversationId !== '' &&
            (task.body ?? '').includes(conversationLabel) &&
            (task.body ?? '').includes(channelLabel);
          const isBulkOrRoleSender =
            /(?:^|[._+-])(noreply|no-reply|info|marketing|newsletter|notification)(?:@|$)/i.test(
              item.message.senderAddress,
            );
          const isSenderOnlyBulkTask =
            isBulkOrRoleSender &&
            (task.body ?? '').includes(item.message.senderAddress);
          return (
            (!isSameConversation && !isSenderOnlyBulkTask) ||
            inboundCandidateTasksWithKeysOf(item.message, [task]).length > 0
          );
        }),
      );
    let judgements: InboundTriageJudgement[];
    let unjudgedMessageIds: string[];
    const triageMessageKeys = aiItems.map((item) =>
      inboundMessageKeyOf(item.message),
    );
    onTriageStarted(triageMessageKeys);
    const runTriageOnce = async (): Promise<{
      judgements: InboundTriageJudgement[];
      unjudgedMessageIds: string[];
    }> => {
      const run = await this.dependencies.triageRepository.runTriage({
        model: input.triageModel,
        prompt: buildInboundTriagePrompt({
          criteriaText: input.criteriaText,
          items: aiItems,
          recentInboundTasks: eligibleRecentInboundTasksOf(),
        }),
      });
      triageUsages.push({
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
      });
      return parseInboundTriageOutput(
        run.rawText,
        aiItems,
        eligibleRecentInboundTasksOf(),
      );
    };
    try {
      const recentTaskCountInPrompt = eligibleRecentInboundTasksOf().length;
      ({ judgements, unjudgedMessageIds } = await runTriageOnce());
      await awaitEarlierBatches();
      if (eligibleRecentInboundTasksOf().length !== recentTaskCountInPrompt)
        ({ judgements, unjudgedMessageIds } = await runTriageOnce());
    } catch (error) {
      const reason = errorReasonOf(error);
      for (const item of aiItems) {
        await this.settleWithoutJudgement(
          item,
          { outcome: 'failed', reason },
          outcomes,
        );
      }
      return;
    } finally {
      onTriageEnded(triageMessageKeys);
    }
    if (unjudgedMessageIds.length > 0 && !skipUnjudgedRetry) {
      const threadAnswerUnjudgedMessageIds = unjudgedMessageIds.filter(
        (messageId) =>
          aiItems.some(
            (item) =>
              item.message.messageId === messageId &&
              threadAnswerMessageKeys.has(inboundMessageKeyOf(item.message)),
          ),
      );
      const unjudgedItems: InboundTriageBatchItem[] = [];
      for (const item of aiItems) {
        if (
          !unjudgedMessageIds.includes(item.message.messageId) ||
          threadAnswerMessageKeys.has(inboundMessageKeyOf(item.message))
        )
          continue;
        if (await state.isProcessed(inboundMessageKeyOf(item.message))) {
          await input.onAlreadyProcessed?.(inboundMessageKeyOf(item.message));
          continue;
        }
        unjudgedItems.push(item);
      }
      if (unjudgedItems.length === 0) {
        for (const item of aiItems) {
          if (!unjudgedMessageIds.includes(item.message.messageId)) continue;
          await this.settleWithoutJudgement(
            item,
            {
              outcome: 'unjudged',
              reason: 'triage returned no judgement for this message',
            },
            outcomes,
          );
        }
        unjudgedMessageIds = [];
      } else {
        for (const messageId of threadAnswerUnjudgedMessageIds) {
          const item = aiItems.find(
            (candidate) => candidate.message.messageId === messageId,
          );
          if (item !== undefined)
            threadAnswerMessageKeys.delete(inboundMessageKeyOf(item.message));
        }
        onTriageStarted(
          unjudgedItems.map((item) => inboundMessageKeyOf(item.message)),
        );
        try {
          const retryRun = await this.dependencies.triageRepository.runTriage({
            model: input.triageModel,
            prompt: buildInboundTriagePrompt({
              criteriaText: input.criteriaText,
              items: unjudgedItems,
              recentInboundTasks: eligibleRecentInboundTasksOf(),
              strict: true,
            }),
          });
          triageUsages.push({
            inputTokens: retryRun.inputTokens,
            outputTokens: retryRun.outputTokens,
          });
          const retryResult = parseInboundTriageOutput(
            retryRun.rawText,
            unjudgedItems,
            eligibleRecentInboundTasksOf(),
          );
          judgements = [...judgements, ...retryResult.judgements];
          unjudgedMessageIds = [
            ...new Set([
              ...retryResult.unjudgedMessageIds,
              ...threadAnswerUnjudgedMessageIds,
            ]),
          ];
        } catch (error) {
          const reason = errorReasonOf(error);
          for (const item of unjudgedItems) {
            await this.settleWithoutJudgement(
              item,
              { outcome: 'failed', reason },
              outcomes,
            );
          }
          unjudgedMessageIds = [];
        } finally {
          onTriageEnded(
            unjudgedItems.map((item) => inboundMessageKeyOf(item.message)),
          );
        }
      }
    }
    const messageById = new Map(
      aiItems.map((item) => [item.message.messageId, item.message]),
    );
    judgements = judgements.map((judgement) => {
      const message = messageById.get(judgement.messageId);
      if (message === undefined) return judgement;
      if (judgement.category !== 'ignore') return judgement;
      const converted = judgementWithWorkNeed(
        judgement,
        gateWorkNeededByMessageKey.get(inboundMessageKeyOf(message)) ?? null,
      );
      if (converted.category !== judgement.category)
        triageCategoryBeforeWorkNeedByKey.set(
          inboundMessageKeyOf(message),
          judgement.category,
        );
      return converted;
    });
    for (const item of aiItems) {
      if (!unjudgedMessageIds.includes(item.message.messageId)) continue;
      const messageKey = inboundMessageKeyOf(item.message);
      const threadTaskUrl = threadTaskByMessageKey.get(messageKey);
      if (
        isDeliveryFailureInboundMessage(item.message) &&
        threadTaskUrl !== undefined
      ) {
        await this.commentInboundMessageOnTask(threadTaskUrl, item.message);
        onGithubWritten?.(messageKey);
        if (threadMatchIsActualByMessageKey.get(messageKey) === true)
          await this.clearNextActionAfterRecord(threadTaskUrl);
        if (threadMatchIsActualByMessageKey.get(messageKey) === true)
          outcomes.push({
            messageKey,
            outcome: 'threadMatchedWoken',
            issueUrl: threadTaskUrl,
            createdTask: false,
          });
        else
          outcomes.push({
            messageKey,
            outcome: 'threadMatchedNotWoken',
            issueUrl: threadTaskUrl,
            category: 'record',
          });
        await input.onBeforeProcessedMark?.(
          messageKey,
          outcomesOfMessage(outcomes, messageKey),
        );
        await state.markProcessed([messageKey]);
        notifyMessageSucceeded(messageKey);
        continue;
      }
      if (
        threadTaskUrl !== undefined &&
        item.message.forwardedSmsOrigin === undefined &&
        threadMatchIsActualByMessageKey.get(messageKey) === true &&
        trustedSentThreadMatchByMessageKey.get(messageKey) === true
      ) {
        await this.commentInboundMessageOnTask(threadTaskUrl, item.message);
        onGithubWritten?.(messageKey);
        await this.clearNextActionAfterRecord(threadTaskUrl);
        outcomes.push({
          messageKey,
          outcome: 'threadMatchedWoken',
          issueUrl: threadTaskUrl,
          createdTask: false,
        });
        await input.onBeforeProcessedMark?.(
          messageKey,
          outcomesOfMessage(outcomes, messageKey),
        );
        await state.markProcessed([messageKey]);
        notifyMessageSucceeded(messageKey);
        continue;
      }
      await this.settleWithoutJudgement(
        item,
        {
          outcome: 'unjudged',
          reason: 'triage returned no judgement for this message',
        },
        outcomes,
      );
    }
    const failedContinuationMessageIds = new Set<string>();
    const releaseGithubTurn =
      acquireGithubTurn === undefined ? undefined : await acquireGithubTurn();
    const judgementByMessageId = new Map(
      judgements.map((judgement) => [judgement.messageId, judgement]),
    );
    const orderedJudgements: InboundTriageJudgement[] = [];
    const visitingMessageIds = new Set<string>();
    const visitedMessageIds = new Set<string>();
    const visitJudgement = (judgement: InboundTriageJudgement): void => {
      if (visitedMessageIds.has(judgement.messageId)) return;
      if (visitingMessageIds.has(judgement.messageId)) return;
      visitingMessageIds.add(judgement.messageId);
      if (
        'destination' in judgement &&
        judgement.destination.kind === 'sameEventMessage'
      ) {
        const referenced = judgementByMessageId.get(
          judgement.destination.messageId,
        );
        if (referenced !== undefined) visitJudgement(referenced);
      }
      visitingMessageIds.delete(judgement.messageId);
      visitedMessageIds.add(judgement.messageId);
      orderedJudgements.push(judgement);
    };
    const sentAtMsOf = (judgement: InboundTriageJudgement): number => {
      const sentAtMs = Date.parse(
        messageById.get(judgement.messageId)?.sentAtIso ?? '',
      );
      return Number.isNaN(sentAtMs) ? 0 : sentAtMs;
    };
    [...judgements]
      .sort((a, b) => sentAtMsOf(a) - sentAtMsOf(b))
      .forEach(visitJudgement);
    for (const judgement of orderedJudgements) {
      const message = messageById.get(judgement.messageId);
      if (
        message === undefined ||
        (message.channel !== 'chat' &&
          meetingNameOfInboundMessage(message) === null)
      )
        continue;
      const item = aiItems.find(
        (candidateItem) =>
          candidateItem.message.messageId === judgement.messageId,
      );
      if (item === undefined) continue;
      const continuationCandidates = eligibleCandidatesOf(
        trackerKeyOf(message),
        item.candidates,
      ).filter(
        (candidate) =>
          candidate.sharedNames !== undefined &&
          candidate.sharedNames.length > 0,
      );
      if (continuationCandidates.length === 0) continue;
      const isMeetingNotesNotice =
        meetingNameOfInboundMessage(message) !== null;
      const selectedIssueUrl =
        'destination' in judgement &&
        judgement.destination.kind === 'existingTask'
          ? judgement.destination.issueUrl
          : null;
      const shownCandidateIssueUrls = new Set(
        item.candidates
          .slice(0, INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE * 2)
          .map((candidate) => candidate.issueUrl),
      );
      const canContinue =
        judgement.category === 'ignore' ||
        judgement.destination.kind === 'newTask' ||
        judgement.destination.kind === 'withoutDestination' ||
        (isMeetingNotesNotice &&
          selectedIssueUrl !== null &&
          continuationCandidates.some(
            (candidate) => !shownCandidateIssueUrls.has(candidate.issueUrl),
          ));
      if (!canContinue) continue;
      try {
        const candidatesForContinuation =
          isMeetingNotesNotice && selectedIssueUrl !== null
            ? [
                ...continuationCandidates.filter(
                  (candidate) => candidate.issueUrl === selectedIssueUrl,
                ),
                ...continuationCandidates.filter(
                  (candidate) => candidate.issueUrl !== selectedIssueUrl,
                ),
              ]
            : continuationCandidates;
        const continuationCandidateGroups = isMeetingNotesNotice
          ? chunkInboundItems(
              candidatesForContinuation,
              INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE,
            )
          : [continuationCandidates];
        let continuedTaskUrl: string | null = null;
        for (const continuationCandidateGroup of continuationCandidateGroups) {
          const continuationRun =
            await this.dependencies.triageRepository.runTriage({
              model: input.triageModel,
              prompt: buildInboundMatterContinuationPrompt(
                message,
                continuationCandidateGroup,
              ),
            });
          triageUsages.push({
            inputTokens: continuationRun.inputTokens,
            outputTokens: continuationRun.outputTokens,
          });
          continuedTaskUrl = parseInboundMatterContinuationOutput(
            continuationRun.rawText,
            continuationCandidates,
          );
          if (continuedTaskUrl !== null) break;
        }
        if (continuedTaskUrl === null) continue;
        const judgementIndex = judgements.indexOf(judgement);
        judgements[judgementIndex] =
          judgement.category === 'action'
            ? {
                messageId: judgement.messageId,
                category: 'action',
                destination: {
                  kind: 'existingTask',
                  issueUrl: continuedTaskUrl,
                },
              }
            : {
                messageId: judgement.messageId,
                category: 'record',
                destination: {
                  kind: 'existingTask',
                  issueUrl: continuedTaskUrl,
                },
              };
      } catch (error) {
        failedContinuationMessageIds.add(judgement.messageId);
        await this.settleWithoutJudgement(
          item,
          { outcome: 'failed', reason: errorReasonOf(error) },
          outcomes,
        );
      }
    }
    for (const [
      judgementIndex,
      orderedJudgement,
    ] of orderedJudgements.entries()) {
      orderedJudgements[judgementIndex] =
        judgements.find(
          (judgement) => judgement.messageId === orderedJudgement.messageId,
        ) ?? orderedJudgement;
    }
    for (const judgement of orderedJudgements) {
      const message = messageById.get(judgement.messageId);
      if (message === undefined) continue;
      if (failedContinuationMessageIds.has(judgement.messageId)) continue;
      const messageKey = inboundMessageKeyOf(message);
      let completedMessageKey: string | null = null;
      try {
        const candidateItem = aiItems.find(
          (item) => item.message.messageId === judgement.messageId,
        );
        const sameConversationIssueUrl =
          message.conversationId === ''
            ? undefined
            : (taskUrlByRecordKey.get(inboundSameConversationKeyOf(message)) ??
              inboundLinkedTaskOf(message, [
                ...eligibleRecentInboundTasksOf(),
                ...(candidateItem?.candidates ?? []),
              ])?.issueUrl);
        const sameTaskIssueUrl =
          sameConversationIssueUrl ??
          (await this.sameItemIssueUrlOf(input.project, message));
        const candidateIssueUrls = new Set(
          (candidateItem?.candidates ?? []).map(
            (candidate) => candidate.issueUrl,
          ),
        );
        const linkedTaskIssueUrl =
          sameTaskIssueUrl !== undefined &&
          candidateIssueUrls.has(sameTaskIssueUrl)
            ? sameTaskIssueUrl
            : undefined;
        const judgementIssueUrl =
          'destination' in judgement &&
          judgement.destination.kind === 'existingTask'
            ? judgement.destination.issueUrl
            : null;
        const resolvedJudgement: InboundTriageJudgement =
          'destination' in judgement &&
          judgement.destination.kind === 'sameEventMessage'
            ? (() => {
                const issueUrl = sameEventTaskUrlByMessageId.get(
                  judgement.destination.messageId,
                );
                if (issueUrl !== undefined)
                  return {
                    messageId: judgement.messageId,
                    category: judgement.category,
                    destination: { kind: 'existingTask', issueUrl },
                  };
                if (judgement.category === 'action')
                  return {
                    messageId: judgement.messageId,
                    category: 'action' as const,
                    destination: judgement.destination.fallbackDestination ?? {
                      kind: 'newTask',
                    },
                  };
                return {
                  messageId: judgement.messageId,
                  category: 'record' as const,
                  destination:
                    judgement.destination.fallbackDestination?.kind ===
                    'existingTask'
                      ? judgement.destination.fallbackDestination
                      : linkedTaskIssueUrl !== undefined
                        ? {
                            kind: 'existingTask',
                            issueUrl: linkedTaskIssueUrl,
                          }
                        : { kind: 'withoutDestination' },
                };
              })()
            : linkedTaskIssueUrl !== undefined &&
                judgement.category !== 'action' &&
                judgement.category === 'record' &&
                (judgementIssueUrl === null ||
                  judgementIssueUrl === linkedTaskIssueUrl)
              ? {
                  messageId: judgement.messageId,
                  category: 'record' as const,
                  destination: {
                    kind: 'existingTask',
                    issueUrl: linkedTaskIssueUrl,
                  },
                }
              : judgement;
        const hasPhoneMatchedRecordDestination =
          resolvedJudgement.category === 'record' &&
          isCallNoticeInboundMessage(message) &&
          (phoneTaskUrlsByMessageKey.get(messageKey)?.length ?? 0) > 0;
        const hasRecordDestination =
          linkedTaskIssueUrl !== undefined ||
          threadTaskByMessageKey.get(messageKey) != null ||
          hasPhoneMatchedRecordDestination;
        const effectiveJudgement = judgementWithWorkNeed(
          resolvedJudgement,
          hasRecordDestination
            ? null
            : (gateWorkNeededByMessageKey.get(messageKey) ?? null),
        );
        if (
          effectiveJudgement.category !== resolvedJudgement.category &&
          resolvedJudgement.category !== 'action'
        )
          triageCategoryBeforeWorkNeedByKey.set(
            messageKey,
            resolvedJudgement.category,
          );
        const body = await this.act(
          message,
          effectiveJudgement,
          input.project,
          createdBySameMatter,
          createdByIdenticalMessage,
          linkedTaskIssueUrl !== undefined &&
            effectiveJudgement.category === 'ignore'
            ? null
            : (threadTaskByMessageKey.get(messageKey) ?? null),
          threadMatchIsActualByMessageKey.get(messageKey) ?? false,
          trustedSentThreadMatchByMessageKey.get(messageKey) ?? false,
          phoneTaskUrlsByMessageKey.get(messageKey) ?? [],
          rankedCounterpartyTasksByMessageKey.get(messageKey) ?? [],
          ownerReplyTaskUrlByThread,
          reserveNewTask,
          releaseNewTaskReservation,
          onGithubWritten,
        );
        const issueUrl = 'issueUrl' in body ? body.issueUrl : null;
        if (issueUrl !== null)
          sameEventTaskUrlByMessageId.set(judgement.messageId, issueUrl);
        if (issueUrl !== null && message.conversationId !== '')
          taskUrlByRecordKey.set(
            inboundSameConversationKeyOf(message),
            issueUrl,
          );
        const createdTask =
          body.outcome === 'ownerReplyTaskRouted' && body.createdOwnerReplyTask
            ? body.ownerReplyIssueUrl
            : null;
        if (createdTask !== null)
          sameEventTaskUrlByMessageId.set(judgement.messageId, createdTask);
        if (body.outcome === 'taskCreated') {
          const task = recentInboundTasks.find(
            (candidate) => candidate.issueUrl === body.issueUrl,
          );
          if (task === undefined)
            recentInboundTasks.push({
              issueUrl: body.issueUrl,
              title: inboundNewTaskTitleOf(message),
              body: inboundNewTaskBodyOf(message),
            });
        }
        if (body.outcome === 'rateLimited') {
          await this.handOverRateLimitedMessage(
            input,
            message,
            effectiveJudgement,
            sentRecordTasksByMessageKey.get(messageKey) ?? [],
            notifyMessageSucceeded,
          );
          outcomes.push({ messageKey, ...body });
          continue;
        }
        const commentedIssueUrls = new Set(commentedIssueUrlsOf(body));
        const sentRecordResult = await this.postSentRecordComments(
          message,
          sentRecordTasksByMessageKey.get(messageKey) ?? [],
          commentedIssueUrls,
          onGithubWritten,
        );
        if (sentRecordResult.rateLimited) {
          await this.markSentRecordFailureMarkers(
            messageKey,
            commentedIssueUrls,
            sentRecordResult.succeededIssueUrls,
          );
          outcomes.push({ messageKey, ...body }, ...sentRecordResult.outcomes, {
            messageKey,
            outcome: 'searchRateLimited',
            reason: sentRecordResult.reason,
            resetAtEpochSeconds: sentRecordResult.resetAtEpochSeconds,
          });
          continue;
        }
        outcomes.push({ messageKey, ...body }, ...sentRecordResult.outcomes);
        if (sentRecordResult.failures.length > 0) {
          await this.markSentRecordFailureMarkers(
            messageKey,
            commentedIssueUrls,
            sentRecordResult.succeededIssueUrls,
          );
          outcomes.push({
            messageKey,
            outcome: 'failed',
            reason: sentRecordResult.failures.join('\n'),
          });
          continue;
        }
        completedMessageKey = messageKey;
      } catch (error) {
        if (error instanceof InboundSearchRateLimitError) {
          outcomes.push({
            messageKey,
            outcome: 'searchRateLimited',
            reason: error.message,
            resetAtEpochSeconds: error.resetAtEpochSeconds,
          });
          continue;
        }
        outcomes.push({
          messageKey,
          outcome: 'failed',
          reason: errorReasonOf(error),
        });
      }
      if (completedMessageKey !== null) {
        await input.onBeforeProcessedMark?.(
          completedMessageKey,
          outcomesOfMessage(outcomes, completedMessageKey),
        );
        await state.markProcessed([completedMessageKey]);
        notifyMessageSucceeded(completedMessageKey);
      }
    }
    releaseGithubTurn?.();
  }

  private async handOverRateLimitedMessage(
    input: Pick<
      ProcessInboundMessagesInput,
      'onRateLimited' | 'onBeforeProcessedMark'
    >,
    message: InboundMessage,
    judgement: InboundTriageJudgement,
    sentRecordTasks: CandidateTask[],
    notifyMessageSucceeded: (messageKey: string) => void,
  ): Promise<void> {
    if (input.onRateLimited === undefined) return;
    const messageKey = inboundMessageKeyOf(message);
    await input.onRateLimited(message, judgement, sentRecordTasks);
    await input.onBeforeProcessedMark?.(messageKey, [
      { messageKey, outcome: 'rateLimited' },
    ]);
    await this.dependencies.processedStateRepository.markProcessed([
      messageKey,
    ]);
    notifyMessageSucceeded(messageKey);
  }

  private pushFailureOutcome(
    outcomes: InboundMessageOutcome[],
    messageKey: string,
    error: unknown,
  ): void {
    if (error instanceof InboundSearchRateLimitError)
      outcomes.push({
        messageKey,
        outcome: 'searchRateLimited',
        reason: error.message,
        resetAtEpochSeconds: error.resetAtEpochSeconds,
      });
    else
      outcomes.push({
        messageKey,
        outcome: 'failed',
        reason: errorReasonOf(error),
      });
  }

  private async sentRecordTasksOf(
    message: InboundMessage,
    project: InboundIngestProjectConfig,
    preloadedSentMessages?: SentMessage[],
  ): Promise<CandidateTask[]> {
    if (message.channel !== 'gmail') return [];
    const conversationId = candidateSearchTermsOf(message).conversationId;
    if (conversationId === null) return [];
    const sentMessages =
      preloadedSentMessages ??
      (this.dependencies.sentMessagesOfThread === undefined
        ? []
        : await this.dependencies.sentMessagesOfThread(conversationId));
    const nonRootSentMessages = sentMessages.filter(
      (sentMessage) => sentMessage.sentMessageId !== conversationId,
    );
    if (
      this.dependencies.taskRepository.searchOpenTasksMentioningSentMessages ===
      undefined
    )
      return [];
    const sentRecordTasks =
      await this.dependencies.taskRepository.searchOpenTasksMentioningSentMessages(
        project,
        nonRootSentMessages,
      );
    if (
      this.dependencies.taskRepository
        .searchOpenTasksMentioningConversationAfterSentMessages === undefined
    )
      return sentRecordTasks;
    const conversationRecordTasks =
      await this.dependencies.taskRepository.searchOpenTasksMentioningConversationAfterSentMessages(
        project,
        conversationId,
        nonRootSentMessages,
      );
    const sentRecordTaskUrls = new Set(
      sentRecordTasks.map((task) => task.issueUrl),
    );
    return [
      ...sentRecordTasks,
      ...conversationRecordTasks.filter(
        (task) => !sentRecordTaskUrls.has(task.issueUrl),
      ),
    ];
  }

  private async partySentRecordTasksOf(
    message: InboundMessage,
    tasks: CandidateTask[],
    triageModel: string,
  ): Promise<{ tasks: CandidateTask[]; usage: InboundTriageUsage | null }> {
    const mentionedTasks = tasks.filter(
      (task) => task.mentionExcerpts !== undefined,
    );
    if (mentionedTasks.length === 0) return { tasks, usage: null };
    const run = await this.dependencies.triageRepository.runTriage({
      model: triageModel,
      prompt: buildInboundSentRecordPartyPrompt(message, mentionedTasks),
    });
    const partyIssueUrls = new Set(
      parseInboundSentRecordPartyOutput(run.rawText, mentionedTasks),
    );
    return {
      tasks: tasks.filter(
        (task) =>
          task.mentionExcerpts === undefined ||
          partyIssueUrls.has(task.issueUrl),
      ),
      usage: { inputTokens: run.inputTokens, outputTokens: run.outputTokens },
    };
  }

  private async rootSentRecordTasksOf(
    message: InboundMessage,
    project: InboundIngestProjectConfig,
    preloadedSentMessages?: SentMessage[],
  ): Promise<CandidateTask[]> {
    if (message.channel !== 'gmail') return [];
    const conversationId = candidateSearchTermsOf(message).conversationId;
    if (conversationId === null) return [];
    if (this.dependencies.sentMessagesOfThread === undefined) return [];
    if (
      this.dependencies.taskRepository.searchOpenTasksMentioningSentMessages ===
      undefined
    )
      return [];
    const rootSentMessages = (
      preloadedSentMessages ??
      (await this.dependencies.sentMessagesOfThread(conversationId))
    ).filter((sentMessage) => sentMessage.sentMessageId === conversationId);
    if (rootSentMessages.length === 0) return [];
    return this.dependencies.taskRepository.searchOpenTasksMentioningSentMessages(
      project,
      rootSentMessages,
      { rootConversationId: conversationId },
    );
  }

  private async postSentRecordComments(
    message: InboundMessage,
    tasks: CandidateTask[],
    bodyCommentedIssueUrls: ReadonlySet<string>,
    onGithubWritten?: (messageKey: string) => void,
  ): Promise<{
    failures: string[];
    rateLimited: boolean;
    reason: string;
    resetAtEpochSeconds: number | null;
    outcomes: InboundMessageOutcome[];
    succeededIssueUrls: string[];
  }> {
    const messageKey = inboundMessageKeyOf(message);
    const failures: string[] = [];
    const outcomes: InboundMessageOutcome[] = [];
    const succeededIssueUrls: string[] = [];
    for (const task of tasks) {
      if (bodyCommentedIssueUrls.has(task.issueUrl)) continue;
      if (
        await this.isRetryMarkerProcessed(
          `inbound-body-commented:${messageKey}:${task.issueUrl}`,
        )
      )
        continue;
      if (
        await this.isRetryMarkerProcessed(
          `inbound-sent-record:${messageKey}:${task.issueUrl}`,
        )
      ) {
        succeededIssueUrls.push(task.issueUrl);
        continue;
      }
      try {
        await this.commentInboundMessageOnTask(task.issueUrl, message);
        onGithubWritten?.(messageKey);
        await this.clearNextActionAfterRecord(task.issueUrl);
        succeededIssueUrls.push(task.issueUrl);
        outcomes.push({
          messageKey,
          outcome: 'threadMatchedWoken',
          issueUrl: task.issueUrl,
          createdTask: false,
          sentRecordFanout: true,
        });
      } catch (error) {
        if (error instanceof InboundSearchRateLimitError)
          return {
            failures,
            rateLimited: true,
            reason: error.message,
            resetAtEpochSeconds: error.resetAtEpochSeconds,
            outcomes,
            succeededIssueUrls,
          };
        failures.push(errorReasonOf(error));
      }
    }
    return {
      failures,
      rateLimited: false,
      reason: '',
      resetAtEpochSeconds: null,
      outcomes,
      succeededIssueUrls,
    };
  }

  private async markSentRecordFailureMarkers(
    messageKey: string,
    bodyCommentedIssueUrls: ReadonlySet<string>,
    succeededSentRecordIssueUrls: readonly string[],
  ): Promise<void> {
    await this.markRetryMarkers([
      `inbound-body-done:${messageKey}`,
      ...[...bodyCommentedIssueUrls].map(
        (issueUrl) => `inbound-body-commented:${messageKey}:${issueUrl}`,
      ),
      ...succeededSentRecordIssueUrls.map(
        (issueUrl) => `inbound-sent-record:${messageKey}:${issueUrl}`,
      ),
    ]);
  }

  private async isRetryMarkerProcessed(key: string): Promise<boolean> {
    if (this.retryMarkerKeys.has(key)) return true;
    return this.dependencies.processedStateRepository.isProcessed(key);
  }

  private async awaitPendingRetryMarkerWrites(): Promise<void> {
    const writes = [...this.pendingRetryMarkerWrites];
    try {
      await Promise.all(writes);
    } finally {
      for (const write of writes) this.pendingRetryMarkerWrites.delete(write);
    }
  }

  private async markRetryMarkers(keys: string[]): Promise<void> {
    for (const key of keys) this.retryMarkerKeys.add(key);
    await this.dependencies.processedStateRepository.markProcessed(keys);
  }

  private async settleWithoutJudgement(
    item: InboundTriageBatchItem,
    fallbackOutcome: { outcome: 'failed' | 'unjudged'; reason: string },
    outcomes: InboundMessageOutcome[],
  ): Promise<void> {
    const messageKey = inboundMessageKeyOf(item.message);
    outcomes.push({ messageKey, ...fallbackOutcome });
  }

  private async ownerReplyOutcomeOf(
    message: InboundMessage,
    ownerHeldIssueUrl: string,
    project: InboundIngestProjectConfig,
    ownerReplyTaskUrlByThread: Map<string, string>,
    reserveNewTask: () => boolean,
    releaseNewTaskReservation?: () => void,
    onGithubWritten?: (messageKey: string) => void,
  ): Promise<InboundOutcomeBody | null> {
    const messageKey = inboundMessageKeyOf(message);
    const ownerReplyTask = this.dependencies.ownerReplyTask;
    const statusRepository = this.dependencies.issueStatusRepository;
    if (ownerReplyTask === undefined || statusRepository === undefined)
      return null;
    const snapshot = await statusRepository.readIssueStatus(ownerHeldIssueUrl);
    if (
      snapshot === null ||
      snapshot.isClosed ||
      !isInboundOwnerHeldStatus(snapshot.status)
    )
      return null;
    const threadKey = message.conversationId;
    const replyRepository = inboundIssueRepositoryOf(ownerHeldIssueUrl);
    const memoKey = `${replyRepository}\n${threadKey}`;
    const existing =
      ownerReplyTaskUrlByThread.get(memoKey) ??
      inboundOwnerReplyTaskOf(
        await this.dependencies.taskRepository.searchOpenTasksMentioning(
          { taskRepository: replyRepository, projectUrl: project.projectUrl },
          inboundOwnerReplyMarkerOf(threadKey),
        ),
        threadKey,
      )?.issueUrl ??
      null;
    let replyTaskUrl: string;
    let createdOwnerReplyTask = false;
    if (existing !== null) {
      replyTaskUrl = existing;
    } else {
      if (!reserveNewTask()) return { outcome: 'rateLimited' };
      try {
        const title = inboundNewTaskTitleOf(message);
        const created = await this.dependencies.taskRepository.createTask({
          taskRepository: replyRepository,
          title,
          body: inboundOwnerReplyTaskBodyOf({
            threadKey,
            ownerHeldIssueUrl,
            message,
            bodyNote: ownerReplyTask.bodyNote,
          }),
          labelNames: newTaskLabelNamesOf({ title, project }),
        });
        onGithubWritten?.(messageKey);
        replyTaskUrl = created.issueUrl;
      } catch (error) {
        releaseNewTaskReservation?.();
        throw error;
      }
      createdOwnerReplyTask = true;
    }
    ownerReplyTaskUrlByThread.set(memoKey, replyTaskUrl);
    await this.commentInboundMessageOnTask(replyTaskUrl, message);
    onGithubWritten?.(messageKey);
    if (!createdOwnerReplyTask)
      await this.clearNextActionAfterRecord(replyTaskUrl);
    await this.commentInboundMessageOnTask(ownerHeldIssueUrl, message);
    onGithubWritten?.(messageKey);
    await this.clearNextActionAfterRecord(ownerHeldIssueUrl);
    return {
      outcome: 'ownerReplyTaskRouted',
      issueUrl: ownerHeldIssueUrl,
      ownerReplyIssueUrl: replyTaskUrl,
      createdOwnerReplyTask,
    };
  }

  private async act(
    message: InboundMessage,
    judgement: InboundTriageJudgement,
    project: InboundIngestProjectConfig,
    createdBySameMatter: Map<string, CandidateTask>,
    createdByIdenticalMessage: Map<string, CandidateTask>,
    threadTaskUrl: string | null,
    threadMatchIsActual: boolean,
    trustedSentThreadMatch: boolean,
    phoneTaskUrls: string[],
    rankedCounterpartyTasks: CandidateTask[],
    ownerReplyTaskUrlByThread: Map<string, string>,
    reserveNewTask: () => boolean,
    releaseNewTaskReservation?: () => void,
    onGithubWritten?: (messageKey: string) => void,
  ): Promise<InboundOutcomeBody> {
    const messageKey = inboundMessageKeyOf(message);
    const phoneRecordTaskUrls =
      isCallNoticeInboundMessage(message) &&
      judgement.category === 'record' &&
      judgement.destination.kind === 'withoutDestination'
        ? phoneTaskUrls
        : [];
    for (const issueUrl of phoneRecordTaskUrls) {
      await this.commentInboundMessageOnTask(issueUrl, message);
      onGithubWritten?.(messageKey);
      await this.clearNextActionAfterRecord(issueUrl);
    }
    if (judgement.category === 'ignore') {
      if (
        threadTaskUrl === null ||
        (!threadMatchIsActual && judgement.connectedTaskUrl !== threadTaskUrl)
      ) {
        try {
          const skippedMessageLog = this.dependencies.skippedMessageLog;
          if (skippedMessageLog === undefined)
            throw new Error('skippedMessageLog is not configured');
          await skippedMessageLog.append({
            messageId: message.messageId,
            sender: message.senderAddress,
            subject: message.subject,
            receivedAt: message.sentAtIso,
            reason: 'triageIgnoreWithoutDestination',
          });
        } catch (error) {
          this.dependencies.errorSink?.(error);
          throw error;
        }
        return { outcome: 'ignored' };
      }
      await this.commentInboundMessageOnTask(threadTaskUrl, message);
      onGithubWritten?.(messageKey);
      await this.clearNextActionAfterRecord(threadTaskUrl);
      return {
        outcome: 'threadMatchedNotWoken',
        issueUrl: threadTaskUrl,
        category: 'ignore',
      };
    }
    if (judgement.category === 'action') {
      if (
        judgement.destination.kind === 'newTask' &&
        rankedCounterpartyTasks.length > 0 &&
        message.forwardedSmsOrigin === undefined
      ) {
        const destination = rankedCounterpartyTasks.filter(
          (task) => task.counterpartySendRecordRank === 'latestBeforeReceipt',
        )[0];
        await this.commentInboundMessageOnTask(destination.issueUrl, message);
        onGithubWritten?.(messageKey);
        await this.clearNextActionAfterRecord(destination.issueUrl);
        return {
          outcome: 'threadMatchedWoken',
          issueUrl: destination.issueUrl,
          createdTask: false,
        };
      }
      const ownerHeldIssueUrl =
        (message.forwardedSmsOrigin === undefined ? threadTaskUrl : null) ??
        (judgement.destination.kind === 'existingTask' &&
        message.forwardedSmsOrigin === undefined
          ? judgement.destination.issueUrl
          : null);
      if (ownerHeldIssueUrl !== null) {
        const routed = await this.ownerReplyOutcomeOf(
          message,
          ownerHeldIssueUrl,
          project,
          ownerReplyTaskUrlByThread,
          reserveNewTask,
          releaseNewTaskReservation,
          onGithubWritten,
        );
        if (routed !== null) return routed;
      }
      if (
        threadTaskUrl !== null &&
        message.forwardedSmsOrigin === undefined &&
        threadMatchIsActual &&
        judgement.category === 'action'
      ) {
        await this.commentInboundMessageOnTask(threadTaskUrl, message);
        onGithubWritten?.(messageKey);
        await this.clearNextActionAfterRecord(threadTaskUrl);
        return {
          outcome: 'threadMatchedWoken',
          issueUrl: threadTaskUrl,
          createdTask: false,
        };
      }
    }
    if (
      threadTaskUrl !== null &&
      threadMatchIsActual &&
      trustedSentThreadMatch &&
      judgement.category === 'record'
    ) {
      await this.commentInboundMessageOnTask(threadTaskUrl, message);
      onGithubWritten?.(messageKey);
      await this.clearNextActionAfterRecord(threadTaskUrl);
      return {
        outcome: 'threadMatchedWoken',
        issueUrl: threadTaskUrl,
        createdTask: false,
      };
    }
    if (
      threadTaskUrl !== null &&
      (threadMatchIsActual ||
        (judgement.destination.kind === 'existingTask' &&
          judgement.destination.issueUrl === threadTaskUrl)) &&
      (judgement.category === 'record' ||
        judgement.destination.kind === 'withoutDestination')
    ) {
      if (phoneRecordTaskUrls.includes(threadTaskUrl))
        return {
          outcome: 'threadMatchedNotWoken',
          issueUrl: threadTaskUrl,
          category: 'record',
        };
      await this.commentInboundMessageOnTask(threadTaskUrl, message);
      onGithubWritten?.(messageKey);
      return {
        outcome: 'threadMatchedNotWoken',
        issueUrl: threadTaskUrl,
        category: 'record',
      };
    }
    if (phoneRecordTaskUrls.length > 0)
      return { outcome: 'recorded', issueUrl: phoneRecordTaskUrls[0] };
    if (
      judgement.destination.kind === 'existingTask' &&
      !(
        judgement.category === 'action' &&
        message.forwardedSmsOrigin !== undefined
      )
    ) {
      const issueUrl = judgement.destination.issueUrl;
      await this.commentInboundMessageOnTask(issueUrl, message);
      onGithubWritten?.(messageKey);
      await this.clearNextActionAfterRecord(issueUrl);
      if (threadMatchIsActual)
        return { outcome: 'threadMatchedWoken', issueUrl, createdTask: false };
      return judgement.category === 'record'
        ? { outcome: 'recorded', issueUrl }
        : { outcome: 'actionOnExistingTask', issueUrl };
    }
    const matterKeyBase =
      message.conversationId.length > 0
        ? `${message.channel}\n${message.conversationId}\n${message.senderAddress}`
        : null;
    const matterKey =
      matterKeyBase === null
        ? null
        : lacksThreadReplyHeaderInboundMessage(message) &&
            platformIdentifierTermsOf(message).length > 0
          ? `${matterKeyBase}\n${[...platformIdentifierTermsOf(message)]
              .sort()
              .join('\n')}`
          : matterKeyBase;
    const matterLock =
      matterKey === null
        ? null
        : await acquireInboundMatterLock(
            this.dependencies.processedStateRepository,
            matterKey,
          );
    try {
      if (matterLock?.contended) {
        try {
          const createdTask = (
            await this.dependencies.taskRepository.searchOpenTasksRecordingConversation(
              project,
              message.conversationId,
            )
          )[0];
          if (createdTask !== undefined)
            return await this.commentOnAlreadyCreatedTask(
              message,
              judgement,
              createdTask,
              threadMatchIsActual,
              onGithubWritten,
            );
        } catch (error) {
          this.dependencies.errorSink?.(error);
          throw error;
        }
      }
      const alreadyCreated =
        matterKey === null ? undefined : createdBySameMatter.get(matterKey);
      if (
        matterKey !== null &&
        alreadyCreated !== undefined &&
        alreadyCreated !== null &&
        judgement.category !== 'action'
      ) {
        createdBySameMatter.set(matterKey, alreadyCreated);
        return await this.commentOnAlreadyCreatedTask(
          message,
          judgement,
          alreadyCreated,
          threadMatchIsActual,
          onGithubWritten,
        );
      }
      const identicalMessageKey = inboundIdenticalMessageKeyOf(message);
      const identicalMessageTask =
        identicalMessageKey === null
          ? undefined
          : createdByIdenticalMessage.get(identicalMessageKey);
      if (identicalMessageTask !== undefined) {
        return await this.commentOnAlreadyCreatedTask(
          message,
          judgement,
          identicalMessageTask,
          threadMatchIsActual,
          onGithubWritten,
        );
      }
      if (
        judgement.category === 'record' &&
        judgement.destination.kind === 'withoutDestination'
      ) {
        try {
          const skippedMessageLog = this.dependencies.skippedMessageLog;
          if (skippedMessageLog === undefined)
            throw new Error('skippedMessageLog is not configured');
          await skippedMessageLog.append({
            messageId: message.messageId,
            sender: message.senderAddress,
            subject: message.subject,
            receivedAt: message.sentAtIso,
            reason: 'triageRecordWithoutDestination',
          });
        } catch (error) {
          this.dependencies.errorSink?.(error);
          throw error;
        }
        return { outcome: 'ignored' };
      }
      if (!reserveNewTask()) return { outcome: 'rateLimited' };
      let created: CandidateTask;
      try {
        const title = inboundNewTaskTitleOf(message);
        created = await this.dependencies.taskRepository.createTask({
          taskRepository: project.taskRepository,
          title,
          body: inboundNewTaskBodyOf(message),
          labelNames: newTaskLabelNamesOf({ title, project }),
        });
        onGithubWritten?.(messageKey);
      } catch (error) {
        releaseNewTaskReservation?.();
        throw error;
      }
      if (matterKey !== null) createdBySameMatter.set(matterKey, created);
      if (identicalMessageKey !== null)
        createdByIdenticalMessage.set(identicalMessageKey, created);
      return threadMatchIsActual
        ? {
            outcome: 'threadMatchedWoken',
            issueUrl: created.issueUrl,
            createdTask: true,
          }
        : { outcome: 'taskCreated', issueUrl: created.issueUrl };
    } finally {
      matterLock?.release();
    }
  }

  private async commentOnAlreadyCreatedTask(
    message: InboundMessage,
    judgement: InboundTriageJudgement,
    task: CandidateTask,
    threadMatchIsActual: boolean,
    onGithubWritten?: (messageKey: string) => void,
  ): Promise<InboundOutcomeBody> {
    const messageKey = inboundMessageKeyOf(message);
    await this.commentInboundMessageOnTask(task.issueUrl, message);
    onGithubWritten?.(messageKey);
    await this.clearNextActionAfterRecord(task.issueUrl);
    if (threadMatchIsActual)
      return {
        outcome: 'threadMatchedWoken',
        issueUrl: task.issueUrl,
        createdTask: false,
      };
    return judgement.category === 'record'
      ? { outcome: 'recorded', issueUrl: task.issueUrl }
      : { outcome: 'actionOnExistingTask', issueUrl: task.issueUrl };
  }

  private async clearNextActionAfterRecord(issueUrl: string): Promise<void> {
    const repository = this.dependencies.nextActionRepository;
    if (repository === undefined) return;
    try {
      await repository.clearNextActionIfSet(issueUrl);
    } catch (error) {
      this.dependencies.errorSink?.(error);
    }
  }
}
