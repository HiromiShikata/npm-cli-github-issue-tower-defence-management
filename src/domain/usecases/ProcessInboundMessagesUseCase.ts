import type {
  CandidateTask,
  InboundMessage,
  InboundTriageJudgement,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import {
  eligibleCandidatesOf,
  findSingleThreadMatchedTask,
  mergeCandidateTasks,
} from '../services/inboundMessage/inboundCandidateTaskMatch';
import {
  inboundMessageSkipReason,
  isSkippedInboundMessage,
  type InboundSkipReason,
} from '../services/inboundMessage/inboundMessageSkip';
import { spaceNameOfThreadName } from '../services/inboundMessage/inboundThreadKey';
import { isCalendarNotificationInboundMessage } from '../services/inboundMessage/inboundCalendarNotification';
import {
  inboundMessageKeyOf,
  inboundNewTaskBodyOf,
  inboundNewTaskTitleOf,
  inboundTaskCommentBodyOf,
} from '../services/inboundMessage/inboundTaskComment';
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
  buildMeetingNotesPrompt,
  isMeetingNotesInboundMessage,
  meetingNotesDocumentUrlOf,
  meetingNotesFailureCommentBodyOf,
  meetingNotesProposalTaskBodyOf,
  meetingNotesProposalTaskTitleOf,
  meetingNotesRecordCommentBodyOf,
  parseMeetingNotesOutput,
} from '../services/inboundMessage/inboundMeetingNotes';
import {
  candidateSearchTermsOf,
  trackerKeyOf,
} from '../services/inboundMessage/inboundCandidateSearchTerms';
import {
  inboundDigestIssueBody,
  inboundDigestIssueTitleOf,
} from '../services/inboundMessage/inboundDigestIssue';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type {
  InboundIssueWorkflowState,
  InboundTaskRepository,
} from './adapter-interfaces/InboundTaskRepository';
import type { SentMessage } from '../services/inboundMessage/inboundSentMessageOwner';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import type { InboundMeetingNotesDocumentRepository } from './adapter-interfaces/InboundMeetingNotesDocumentRepository';
import {
  InboundChatSpaceLookupError,
  type InboundChatSpaceRepository,
} from './adapter-interfaces/InboundChatSpaceRepository';
import { inboundThreadAnswerOf } from '../services/inboundMessage/inboundThreadAnswer';
import {
  inboundIssueRepositoryOf,
  inboundOwnerReplyMarkerOf,
  inboundOwnerReplyTaskBodyOf,
  inboundOwnerReplyTaskOf,
  isInboundOwnerHeldStatus,
} from '../services/inboundMessage/inboundOwnerReplyTask';

export type InboundOutcomeBody =
  | { outcome: 'skipped'; reason: InboundSkipReason }
  | { outcome: 'calendarNotificationExcluded' }
  | { outcome: 'recordedWithoutDestination' }
  | { outcome: 'recordedToDigest'; issueUrl: string }
  | { outcome: 'recorded'; issueUrl: string }
  | { outcome: 'actionOnExistingTask'; issueUrl: string }
  | { outcome: 'taskCreated'; issueUrl: string }
  | { outcome: 'threadMatchedWoken'; issueUrl: string; createdTask: boolean }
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

export type InboundMessageOutcome = InboundOutcomeBody & { messageKey: string };

export type InboundTriageUsage = { inputTokens: number; outputTokens: number };

export type ProcessInboundMessagesResult = {
  outcomes: InboundMessageOutcome[];
  triageUsages: InboundTriageUsage[];
};

export type ProcessInboundMessagesDependencies = {
  triageRepository: InboundTriageRepository;
  taskRepository: InboundTaskRepository;
  processedStateRepository: InboundProcessedStateRepository;
  clock?: () => Date;
  issueStatusRepository?: InboundIssueStatusRepository;
  threadAnswerRepository?: InboundThreadAnswerRepository;
  chatSpaceRepository?: InboundChatSpaceRepository;
  errorSink?: (error: unknown) => void;
  ownerReplyTask?: { bodyNote: string };
  sentMessagesOfThread?: (threadId: string) => Promise<SentMessage[]>;
  meetingNotesDocumentRepository?: InboundMeetingNotesDocumentRepository;
};

const errorReasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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

const copiedIssueUrlsOf = (body: InboundOutcomeBody): readonly string[] => {
  if (body.outcome === 'taskCreated') return [body.issueUrl];
  if (body.outcome === 'threadMatchedWoken' && body.createdTask)
    return [body.issueUrl];
  return commentedIssueUrlsOf(body);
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

export class ProcessInboundMessagesUseCase {
  constructor(
    private readonly dependencies: ProcessInboundMessagesDependencies,
  ) {}

  private readonly digestIssueUrlByDate = new Map<string, string>();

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

  async execute(input: {
    project: InboundIngestProjectConfig;
    triageModel: string;
    criteriaText: string;
    messages: InboundMessage[];
    reserveNewTask: () => boolean;
    releaseNewTaskReservation?: () => void;
    ownerSenderIds?: readonly string[];
  }): Promise<ProcessInboundMessagesResult> {
    const outcomes: InboundMessageOutcome[] = [];
    const triageUsages: InboundTriageUsage[] = [];
    const createdBySameMatter = new Map<string, CandidateTask>();
    const threadTaskByMessageKey = new Map<string, string>();
    const sentRecordTasksByMessageKey = new Map<string, CandidateTask[]>();
    const ownerReplyTaskUrlByThread = new Map<string, string>();
    const aiItems: InboundTriageBatchItem[] = [];
    const deferredProcessedMessageKeys = new Set<string>();
    const state = this.dependencies.processedStateRepository;
    for (const message of input.messages) {
      const messageKey = inboundMessageKeyOf(message);
      if (await state.isProcessed(messageKey)) continue;
      const bodyDoneKey = `inbound-body-done:${messageKey}`;
      if (await this.isRetryMarkerProcessed(bodyDoneKey)) {
        try {
          const sentRecordTasks = await this.sentRecordTasksOf(
            message,
            input.project,
          );
          const eligibleSentRecordTasks = eligibleCandidatesOf(
            trackerKeyOf(message),
            sentRecordTasks,
          );
          sentRecordTasksByMessageKey.set(messageKey, eligibleSentRecordTasks);
          const retrySentRecordResult = await this.postSentRecordComments(
            message,
            eligibleSentRecordTasks,
            new Set(),
          );
          outcomes.push(...retrySentRecordResult.outcomes);
          if (
            !retrySentRecordResult.rateLimited &&
            retrySentRecordResult.failures.length === 0
          )
            await state.markProcessed([messageKey]);
          else {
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
        } catch (error) {
          this.pushFailureOutcome(outcomes, messageKey, error);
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
          }
          deferredProcessedMessageKeys.add(messageKey);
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
        }
      }
      if (isSkippedInboundMessage(message, input.project.skipLabelIds)) {
        await state.markProcessed([messageKey]);
        const skipReason = inboundMessageSkipReason(
          message,
          input.project.skipLabelIds,
        );
        if (skipReason === null) continue;
        outcomes.push({
          messageKey,
          outcome: 'skipped',
          reason: skipReason,
        });
        continue;
      }
      if (isCalendarNotificationInboundMessage(message)) {
        await state.markProcessed([messageKey]);
        outcomes.push({
          messageKey,
          outcome: 'calendarNotificationExcluded',
        });
        continue;
      }
      try {
        const item = await this.candidatesOf(message, input.project);
        if (item.singleThreadMatchUrl !== null)
          threadTaskByMessageKey.set(messageKey, item.singleThreadMatchUrl);
        sentRecordTasksByMessageKey.set(messageKey, item.sentRecordTasks);
        aiItems.push(item.item);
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
    }
    for (const batch of chunkInboundItems(
      aiItems,
      INBOUND_TRIAGE_BATCH_MAX_MESSAGES,
    )) {
      await this.triageAndAct(
        input,
        batch,
        outcomes,
        triageUsages,
        createdBySameMatter,
        threadTaskByMessageKey,
        sentRecordTasksByMessageKey,
        ownerReplyTaskUrlByThread,
        input.reserveNewTask,
        input.releaseNewTaskReservation,
        deferredProcessedMessageKeys,
      );
    }
    const retryableOutcomes = new Set([
      'failed',
      'searchRateLimited',
      'unjudged',
    ]);
    const processedMessageKeys = [...deferredProcessedMessageKeys].filter(
      (messageKey) =>
        !outcomes.some(
          (outcome) =>
            outcome.messageKey === messageKey &&
            retryableOutcomes.has(outcome.outcome),
        ),
    );
    if (processedMessageKeys.length > 0)
      await state.markProcessed(processedMessageKeys);
    return {
      outcomes,
      triageUsages,
    };
  }

  private async candidatesOf(
    message: InboundMessage,
    project: InboundIngestProjectConfig,
  ): Promise<{
    item: InboundTriageBatchItem;
    singleThreadMatchUrl: string | null;
    sentRecordTasks: CandidateTask[];
  }> {
    const terms = candidateSearchTermsOf(message);
    const trackerKey = trackerKeyOf(message);
    const threadMatched =
      terms.conversationId === null
        ? []
        : eligibleCandidatesOf(
            trackerKey,
            await this.dependencies.taskRepository.searchOpenTasksRecordingConversation(
              project.taskRepository,
              terms.conversationId,
            ),
          );
    const sentRecordTasks = eligibleCandidatesOf(
      trackerKey,
      await this.sentRecordTasksOf(message, project),
    );
    const match = findSingleThreadMatchedTask(message, threadMatched);
    if (match.kind === 'singleThreadMatch')
      return {
        item: { message, candidates: [match.task] },
        singleThreadMatchUrl: match.task.issueUrl,
        sentRecordTasks,
      };
    const trackerKeyMatches =
      trackerKey === null
        ? []
        : await this.dependencies.taskRepository.searchOpenTasksMentioning(
            project.taskRepository,
            trackerKey,
            { includeTitle: true },
          );
    const senderAddressMatches =
      terms.senderAddress === null
        ? []
        : await this.dependencies.taskRepository.searchOpenTasksMentioning(
            project.taskRepository,
            terms.senderAddress,
          );
    const extraTermMatches =
      terms.extraTerm === null
        ? []
        : await this.dependencies.taskRepository.searchOpenTasksMentioning(
            project.taskRepository,
            terms.extraTerm,
          );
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
        if (await taskRepository.taskRecordsConversation(task, conversationKey))
          matchingTasks.push(task);
      return matchingTasks;
    };
    const candidates = mergeCandidateTasks(threadMatched, sentRecordTasks);
    const takenIssueUrls = new Set(candidates.map((task) => task.issueUrl));
    const searchGroups: readonly (readonly CandidateTask[])[] = [
      eligibleCandidatesOf(trackerKey, trackerKeyMatches),
      eligibleCandidatesOf(
        trackerKey,
        await conversationScopedCandidatesOf(senderAddressMatches),
      ),
      eligibleCandidatesOf(
        trackerKey,
        await conversationScopedCandidatesOf(extraTermMatches),
      ),
    ];
    const groupIndexes = searchGroups.map(() => 0);
    while (candidates.length < INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE) {
      let added = false;
      for (const [groupIndex, group] of searchGroups.entries()) {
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
      singleThreadMatchUrl: null,
      sentRecordTasks,
    };
  }

  private async triageAndAct(
    input: {
      project: InboundIngestProjectConfig;
      triageModel: string;
      criteriaText: string;
    },
    aiItems: InboundTriageBatchItem[],
    outcomes: InboundMessageOutcome[],
    triageUsages: InboundTriageUsage[],
    createdBySameMatter: Map<string, CandidateTask>,
    threadTaskByMessageKey: Map<string, string>,
    sentRecordTasksByMessageKey: Map<string, CandidateTask[]>,
    ownerReplyTaskUrlByThread: Map<string, string>,
    reserveNewTask: () => boolean,
    releaseNewTaskReservation?: () => void,
    deferredProcessedMessageKeys: Set<string> = new Set(),
  ): Promise<void> {
    const state = this.dependencies.processedStateRepository;
    let judgements: InboundTriageJudgement[];
    let unjudgedMessageIds: string[];
    try {
      const run = await this.dependencies.triageRepository.runTriage({
        model: input.triageModel,
        prompt: buildInboundTriagePrompt({
          criteriaText: input.criteriaText,
          items: aiItems,
        }),
      });
      triageUsages.push({
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
      });
      ({ judgements, unjudgedMessageIds } = parseInboundTriageOutput(
        run.rawText,
        aiItems,
      ));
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
    }
    if (unjudgedMessageIds.length > 0) {
      const deferredUnjudgedMessageIds = unjudgedMessageIds.filter(
        (messageId) =>
          aiItems.some(
            (item) =>
              item.message.messageId === messageId &&
              deferredProcessedMessageKeys.has(
                inboundMessageKeyOf(item.message),
              ),
          ),
      );
      const unjudgedItems: InboundTriageBatchItem[] = [];
      for (const item of aiItems) {
        if (
          unjudgedMessageIds.includes(item.message.messageId) &&
          !deferredProcessedMessageKeys.has(
            inboundMessageKeyOf(item.message),
          ) &&
          !(await state.isProcessed(inboundMessageKeyOf(item.message)))
        )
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
        for (const messageId of deferredUnjudgedMessageIds) {
          const item = aiItems.find(
            (candidate) => candidate.message.messageId === messageId,
          );
          if (item !== undefined)
            deferredProcessedMessageKeys.delete(
              inboundMessageKeyOf(item.message),
            );
        }
        try {
          const retryRun = await this.dependencies.triageRepository.runTriage({
            model: input.triageModel,
            prompt: buildInboundTriagePrompt({
              criteriaText: input.criteriaText,
              items: unjudgedItems,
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
          );
          judgements = [...judgements, ...retryResult.judgements];
          unjudgedMessageIds = [
            ...new Set([
              ...retryResult.unjudgedMessageIds,
              ...deferredUnjudgedMessageIds,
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
        }
      }
    }
    const messageById = new Map(
      aiItems.map((item) => [item.message.messageId, item.message]),
    );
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
    for (const judgement of judgements) {
      const message = messageById.get(judgement.messageId);
      if (message === undefined) continue;
      const messageKey = inboundMessageKeyOf(message);
      try {
        const body = await this.act(
          message,
          judgement,
          input.project,
          createdBySameMatter,
          threadTaskByMessageKey.get(messageKey) ?? null,
          ownerReplyTaskUrlByThread,
          reserveNewTask,
          releaseNewTaskReservation,
          isMeetingNotesInboundMessage(message),
        );
        if (body.outcome === 'rateLimited') {
          outcomes.push({ messageKey, ...body });
          continue;
        }
        const commentedIssueUrls = new Set(commentedIssueUrlsOf(body));
        const sentRecordResult = await this.postSentRecordComments(
          message,
          sentRecordTasksByMessageKey.get(messageKey) ?? [],
          commentedIssueUrls,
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
        const copiedIssueUrls = copiedIssueUrlsOf(body);
        await this.processMeetingNotes(
          input,
          aiItems.find(
            (candidate) => candidate.message.messageId === message.messageId,
          )?.candidates ?? [],
          message,
          new Set(copiedIssueUrls),
          triageUsages,
          copiedIssueUrls.length === 0 ? null : copiedIssueUrls[0],
        );
        await state.markProcessed([messageKey]);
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
    }
  }

  private async processMeetingNotes(
    input: {
      project: InboundIngestProjectConfig;
      triageModel: string;
    },
    candidates: readonly CandidateTask[],
    message: InboundMessage,
    commentedIssueUrls: ReadonlySet<string>,
    triageUsages: InboundTriageUsage[],
    copiedIssueUrl: string | null,
  ): Promise<void> {
    if (!isMeetingNotesInboundMessage(message)) return;
    let copyPosted = false;
    const postCopyOnce = async (): Promise<void> => {
      if (copiedIssueUrl === null || copyPosted) return;
      copyPosted = true;
      await this.dependencies.taskRepository.commentOnTask(
        copiedIssueUrl,
        inboundTaskCommentBodyOf(message),
      );
    };
    const failure = async (
      stage: Parameters<typeof meetingNotesFailureCommentBodyOf>[0]['stage'],
      reason: string,
    ): Promise<void> => {
      try {
        await postCopyOnce();
      } catch (error) {
        this.dependencies.errorSink?.(error);
      }
      const body = meetingNotesFailureCommentBodyOf({
        subject: message.subject,
        stage,
        reason,
        documentUrl: meetingNotesDocumentUrlOf(message.body),
      });
      if (commentedIssueUrls.size === 0) {
        try {
          await this.dependencies.taskRepository.createTask({
            taskRepository: input.project.taskRepository,
            title: meetingNotesProposalTaskTitleOf(message.subject),
            body,
            labelNames: input.project.newTaskLabelNames,
          });
        } catch (error) {
          this.dependencies.errorSink?.(error);
        }
        return;
      }
      for (const issueUrl of commentedIssueUrls) {
        try {
          await this.dependencies.taskRepository.commentOnTask(issueUrl, body);
        } catch (error) {
          this.dependencies.errorSink?.(error);
        }
      }
    };
    const documentUrl = meetingNotesDocumentUrlOf(message.body);
    if (documentUrl === null) {
      await failure('document', 'no document link in the notification');
      return;
    }
    const reader = this.dependencies.meetingNotesDocumentRepository;
    const configuredReader = input.project.meetingNotesDocumentReader;
    if (reader === undefined || configuredReader === undefined) {
      await failure(
        'document',
        'document reader is not configured for this inbox',
      );
      return;
    }
    let documentText: string;
    try {
      documentText = await reader.readDocumentText({
        documentUrl,
        reader: configuredReader,
      });
    } catch (error) {
      await failure('document', errorReasonOf(error));
      return;
    }
    let analysis: ReturnType<typeof parseMeetingNotesOutput>;
    try {
      const run = await this.dependencies.triageRepository.runTriage({
        model: input.triageModel,
        prompt: buildMeetingNotesPrompt({
          subject: message.subject,
          documentText,
          candidates,
        }),
      });
      triageUsages.push({
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
      });
      analysis = parseMeetingNotesOutput(
        run.rawText,
        new Set(candidates.map((candidate) => candidate.issueUrl)),
      );
    } catch (error) {
      await failure('analysis', errorReasonOf(error));
      return;
    }
    if (analysis.kind === 'failed') {
      await failure('analysis', analysis.reason);
      return;
    }
    const searchKeywords = [
      ...new Set(
        analysis.analysis.items.flatMap((item) => item.searchKeywords),
      ),
    ];
    const taskRepository = this.dependencies.taskRepository;
    let keywordSearchRateLimitNote: string | null = null;
    if (taskRepository.findOpenTaskCandidatesByKeywords !== undefined) {
      let keywordCandidates: CandidateTask[] = [];
      try {
        keywordCandidates =
          await taskRepository.findOpenTaskCandidatesByKeywords(searchKeywords);
      } catch (error) {
        if (!(error instanceof InboundSearchRateLimitError)) {
          await failure('record', errorReasonOf(error));
          return;
        }
        keywordSearchRateLimitNote = `Open-task keyword search was rate limited${
          error.resetAtEpochSeconds === null
            ? ''
            : ` until ${new Date(error.resetAtEpochSeconds * 1000).toISOString()}`
        }. Items were matched only against the candidates found first; check each unmatched item for an existing open task.`;
      }
      const analysisCandidates = mergeCandidateTasks(
        candidates,
        keywordCandidates,
      );
      if (keywordCandidates.length > 0) {
        try {
          const secondRun = await this.dependencies.triageRepository.runTriage({
            model: input.triageModel,
            prompt: buildMeetingNotesPrompt({
              subject: message.subject,
              documentText,
              candidates: analysisCandidates,
            }),
          });
          triageUsages.push({
            inputTokens: secondRun.inputTokens,
            outputTokens: secondRun.outputTokens,
          });
          analysis = parseMeetingNotesOutput(
            secondRun.rawText,
            new Set(analysisCandidates.map((candidate) => candidate.issueUrl)),
          );
        } catch (error) {
          await failure('analysis', errorReasonOf(error));
          return;
        }
        if (analysis.kind === 'failed') {
          await failure('analysis', analysis.reason);
          return;
        }
      }
    }
    try {
      await postCopyOnce();
    } catch (error) {
      this.dependencies.errorSink?.(error);
    }
    const senderAddress = message.senderAddress.toLowerCase();
    const trustedSender = (
      input.project.meetingNotesSenderAddresses ?? []
    ).some(
      (configuredAddress) => configuredAddress.toLowerCase() === senderAddress,
    );
    const copyNotes = [
      ...(keywordSearchRateLimitNote === null
        ? []
        : [
            `Open-task keyword search was rate limited, so items were matched only against the candidates found first.\nReason: ${keywordSearchRateLimitNote}`,
          ]),
      ...(trustedSender
        ? []
        : [
            'The sender is not in meetingNotesSenderAddresses, so items from this notes mail were not written to open tasks. They are listed in the proposal task for approval.',
          ]),
    ];
    for (const note of copyNotes) {
      if (copiedIssueUrl === null) {
        this.dependencies.errorSink?.(new Error(note));
        continue;
      }
      try {
        await this.dependencies.taskRepository.commentOnTask(
          copiedIssueUrl,
          `Meeting notes note.\nSubject: ${message.subject}\n${note}${documentUrl === null ? '' : `\nDocument: ${documentUrl}`}`,
        );
      } catch (error) {
        this.dependencies.errorSink?.(error);
      }
    }
    const recorded = trustedSender
      ? analysis.analysis.items.filter((item) => item.relatedIssueUrl !== null)
      : [];
    const itemDetailsOf = (item: (typeof analysis.analysis.items)[number]) => ({
      title: item.title,
      story: item.story,
      sentence: item.sentence,
      sourceExcerpt: item.sourceExcerpt,
    });
    const unmatched = trustedSender
      ? analysis.analysis.items.filter((item) => item.relatedIssueUrl === null)
      : analysis.analysis.items;
    const recordedItems: Array<{
      issueUrl: string;
      title: string;
      story: string;
      sentence: string;
      sourceExcerpt: string;
      movedToAwaitingWorkspace: boolean;
      nextActionCleared: boolean;
    }> = [];
    const notRecordedItems: Array<{ title: string; reason: string }> = [];
    for (const item of recorded) {
      if (item.relatedIssueUrl === null) continue;
      try {
        await this.dependencies.taskRepository.commentOnTask(
          item.relatedIssueUrl,
          meetingNotesRecordCommentBodyOf({
            subject: message.subject,
            documentUrl,
            text: item.text,
          }),
        );
      } catch (error) {
        const reason = errorReasonOf(error);
        await failure('record', reason);
        notRecordedItems.push({ title: item.title, reason });
        continue;
      }
      let workflowState: InboundIssueWorkflowState;
      try {
        if (
          this.dependencies.taskRepository.readIssueWorkflowState === undefined
        )
          throw new Error('workflow state reader is not configured');
        workflowState =
          await this.dependencies.taskRepository.readIssueWorkflowState(
            item.relatedIssueUrl,
          );
      } catch (error) {
        await failure('record', errorReasonOf(error));
        recordedItems.push({
          issueUrl: item.relatedIssueUrl,
          ...itemDetailsOf(item),
          movedToAwaitingWorkspace: false,
          nextActionCleared: false,
        });
        continue;
      }
      const shouldMoveToAwaitingWorkspace =
        workflowState.status === 'Awaiting Owner' ||
        workflowState.status === 'Awaiting Quality Check';
      const shouldClearNextAction =
        workflowState.nextActionDate !== null ||
        workflowState.nextActionHour !== null;
      let movedToAwaitingWorkspace = false;
      let nextActionCleared = false;
      try {
        const updateIssueWorkflowState =
          this.dependencies.taskRepository.updateIssueWorkflowState?.bind(
            this.dependencies.taskRepository,
          );
        if (shouldMoveToAwaitingWorkspace) {
          if (updateIssueWorkflowState === undefined)
            throw new Error('workflow state updater is not configured');
          await updateIssueWorkflowState(item.relatedIssueUrl, {
            status: 'Awaiting Workspace',
            clearNextAction: false,
          });
          movedToAwaitingWorkspace = true;
        }
        if (shouldClearNextAction) {
          if (updateIssueWorkflowState === undefined)
            throw new Error('workflow state updater is not configured');
          await updateIssueWorkflowState(item.relatedIssueUrl, {
            status: null,
            clearNextAction: true,
          });
          nextActionCleared = true;
        }
      } catch (error) {
        await failure('record', errorReasonOf(error));
      }
      recordedItems.push({
        issueUrl: item.relatedIssueUrl,
        ...itemDetailsOf(item),
        movedToAwaitingWorkspace,
        nextActionCleared,
      });
    }
    if (recorded.length === 0 && unmatched.length === 0) return;
    try {
      await this.dependencies.taskRepository.createTask({
        taskRepository: input.project.taskRepository,
        title: meetingNotesProposalTaskTitleOf(message.subject),
        body: meetingNotesProposalTaskBodyOf({
          documentUrl,
          summary: analysis.analysis.summary,
          recorded: recordedItems,
          notRecorded: notRecordedItems,
          candidates: unmatched.map((item) => itemDetailsOf(item)),
        }),
        labelNames: input.project.newTaskLabelNames,
      });
    } catch (error) {
      await failure('proposal', errorReasonOf(error));
    }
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
  ): Promise<CandidateTask[]> {
    if (message.channel !== 'gmail') return [];
    const conversationId = candidateSearchTermsOf(message).conversationId;
    if (conversationId === null) return [];
    const sentMessages =
      this.dependencies.sentMessagesOfThread === undefined
        ? []
        : await this.dependencies.sentMessagesOfThread(conversationId);
    if (
      this.dependencies.taskRepository.searchOpenTasksMentioningSentMessages !==
      undefined
    )
      return this.dependencies.taskRepository.searchOpenTasksMentioningSentMessages(
        project.taskRepository,
        sentMessages,
      );
    return [];
  }

  private async postSentRecordComments(
    message: InboundMessage,
    tasks: CandidateTask[],
    bodyCommentedIssueUrls: ReadonlySet<string>,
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
        await this.dependencies.taskRepository.commentOnTask(
          task.issueUrl,
          inboundTaskCommentBodyOf(message),
        );
        succeededIssueUrls.push(task.issueUrl);
        outcomes.push({
          messageKey,
          outcome: 'threadMatchedWoken',
          issueUrl: task.issueUrl,
          createdTask: false,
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
    return this.dependencies.processedStateRepository.isProcessed(key);
  }

  private async markRetryMarkers(keys: string[]): Promise<void> {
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
  ): Promise<InboundOutcomeBody | null> {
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
    const tasks = this.dependencies.taskRepository;
    const threadKey = message.conversationId;
    const replyRepository = inboundIssueRepositoryOf(ownerHeldIssueUrl);
    const memoKey = `${replyRepository}\n${threadKey}`;
    const existing =
      ownerReplyTaskUrlByThread.get(memoKey) ??
      inboundOwnerReplyTaskOf(
        await tasks.searchOpenTasksMentioning(
          replyRepository,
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
        const created = await tasks.createTask({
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
        replyTaskUrl = created.issueUrl;
      } catch (error) {
        releaseNewTaskReservation?.();
        throw error;
      }
      createdOwnerReplyTask = true;
    }
    ownerReplyTaskUrlByThread.set(memoKey, replyTaskUrl);
    await tasks.commentOnTask(replyTaskUrl, inboundTaskCommentBodyOf(message));
    await tasks.commentOnTask(
      ownerHeldIssueUrl,
      inboundTaskCommentBodyOf(message),
    );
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
    threadTaskUrl: string | null,
    ownerReplyTaskUrlByThread: Map<string, string>,
    reserveNewTask: () => boolean,
    releaseNewTaskReservation?: () => void,
    deferMeetingNotesActionComment = false,
  ): Promise<InboundOutcomeBody> {
    const tasks = this.dependencies.taskRepository;
    if (judgement.category === 'ignore') {
      if (threadTaskUrl === null) return { outcome: 'ignored' };
      await tasks.commentOnTask(
        threadTaskUrl,
        inboundTaskCommentBodyOf(message),
      );
      return {
        outcome: 'threadMatchedNotWoken',
        issueUrl: threadTaskUrl,
        category: 'ignore',
      };
    }
    if (judgement.category === 'action') {
      const ownerHeldIssueUrl =
        threadTaskUrl ??
        (judgement.destination.kind === 'existingTask'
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
        );
        if (routed !== null) return routed;
      }
    }
    if (threadTaskUrl !== null && judgement.category === 'action') {
      if (deferMeetingNotesActionComment)
        return {
          outcome: 'threadMatchedWoken',
          issueUrl: threadTaskUrl,
          createdTask: false,
        };
      await tasks.commentOnTask(
        threadTaskUrl,
        inboundTaskCommentBodyOf(message),
      );
      return {
        outcome: 'threadMatchedWoken',
        issueUrl: threadTaskUrl,
        createdTask: false,
      };
    }
    if (
      threadTaskUrl !== null &&
      (judgement.category === 'record' ||
        judgement.destination.kind === 'withoutDestination')
    ) {
      await tasks.commentOnTask(
        threadTaskUrl,
        inboundTaskCommentBodyOf(message),
      );
      return {
        outcome: 'threadMatchedNotWoken',
        issueUrl: threadTaskUrl,
        category: 'record',
      };
    }
    if (judgement.destination.kind === 'existingTask') {
      const issueUrl = judgement.destination.issueUrl;
      if (deferMeetingNotesActionComment && judgement.category === 'action')
        return { outcome: 'actionOnExistingTask', issueUrl };
      await tasks.commentOnTask(issueUrl, inboundTaskCommentBodyOf(message));
      if (threadTaskUrl !== null)
        return { outcome: 'threadMatchedWoken', issueUrl, createdTask: false };
      return judgement.category === 'record'
        ? { outcome: 'recorded', issueUrl }
        : { outcome: 'actionOnExistingTask', issueUrl };
    }
    const matterKey =
      message.conversationId.length > 0
        ? `${message.channel}\n${message.conversationId}\n${message.senderAddress}`
        : null;
    const alreadyCreated =
      matterKey === null ? undefined : createdBySameMatter.get(matterKey);
    if (alreadyCreated !== undefined) {
      await tasks.commentOnTask(
        alreadyCreated.issueUrl,
        inboundTaskCommentBodyOf(message),
      );
      if (threadTaskUrl !== null)
        return {
          outcome: 'threadMatchedWoken',
          issueUrl: alreadyCreated.issueUrl,
          createdTask: false,
        };
      return judgement.category === 'record'
        ? { outcome: 'recorded', issueUrl: alreadyCreated.issueUrl }
        : {
            outcome: 'actionOnExistingTask',
            issueUrl: alreadyCreated.issueUrl,
          };
    }
    if (
      judgement.category === 'record' &&
      judgement.destination.kind === 'withoutDestination'
    ) {
      const dateKey = (this.dependencies.clock?.() ?? new Date())
        .toISOString()
        .slice(0, 10);
      const cacheKey = `${project.taskRepository}\n${dateKey}`;
      let issueUrl = this.digestIssueUrlByDate.get(cacheKey);
      if (issueUrl === undefined) {
        const title = inboundDigestIssueTitleOf(dateKey);
        const existing = await tasks.findTaskByExactTitleUpdatedSince({
          taskRepository: project.taskRepository,
          title,
          updatedSinceIso: `${dateKey}T00:00:00Z`,
        });
        if (existing === null) {
          const created = await tasks.createTask({
            taskRepository: project.taskRepository,
            title,
            body: inboundDigestIssueBody,
            labelNames: newTaskLabelNamesOf({ title, project }),
          });
          issueUrl = created.issueUrl;
        } else issueUrl = existing.issueUrl;
        this.digestIssueUrlByDate.set(cacheKey, issueUrl);
      }
      await tasks.commentOnTask(issueUrl, inboundTaskCommentBodyOf(message));
      return { outcome: 'recordedToDigest', issueUrl };
    }
    if (!reserveNewTask()) return { outcome: 'rateLimited' };
    let created: CandidateTask;
    try {
      const title = inboundNewTaskTitleOf(message);
      created = await tasks.createTask({
        taskRepository: project.taskRepository,
        title,
        body: inboundNewTaskBodyOf(message),
        labelNames: newTaskLabelNamesOf({ title, project }),
      });
    } catch (error) {
      releaseNewTaskReservation?.();
      throw error;
    }
    if (matterKey !== null) createdBySameMatter.set(matterKey, created);
    return threadTaskUrl !== null
      ? {
          outcome: 'threadMatchedWoken',
          issueUrl: created.issueUrl,
          createdTask: true,
        }
      : { outcome: 'taskCreated', issueUrl: created.issueUrl };
  }
}
