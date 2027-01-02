import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import {
  inboundMessageSkipReason,
  isSkippedInboundMessage,
} from '../services/inboundMessage/inboundMessageSkip';
import { inboundThreadAnswerOf } from '../services/inboundMessage/inboundThreadAnswer';
import { parseGmailPushNotification } from '../services/inboundMessage/inboundGmailPush';
import { gmailMessageToInboundMessageWithThreadHeaders } from '../services/inboundMessage/inboundGmailMessage';
import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import {
  isDmarcAggregateReportSubject,
  extractDmarcReportXml,
  classifyDmarcAggregateXml,
} from '../services/inboundMessage/dmarcAggregateReport';
import { chatMessageEventToInboundMessage } from '../services/inboundMessage/inboundChatEvent';
import { gmailLabelNameForOutcome } from '../services/inboundMessage/inboundOutcomeLabel';
import {
  GMAIL_WATCH_RENEWAL_MARGIN_MINUTES,
  needsRenewal,
} from '../services/inboundMessage/inboundRenewal';
import { advanceHistoryId } from '../services/inboundMessage/inboundHistoryId';
import {
  isSourceStalled,
  stallIssueBody,
  stallIssueTitle,
  shouldOpenStallIssue,
} from '../services/inboundMessage/inboundStallDetection';
import {
  inboundSkipLogLine,
  inboundServeLogLine,
  redactInboundReason,
} from '../services/inboundMessage/inboundServeLogLine';
import { searchRateLimitWaitMillisecondsOf } from '../services/inboundMessage/inboundSearchRateLimit';
import {
  withInboundOperation,
  withInboundOperationSync,
  InboundOperationError,
  inboundOperationCause,
} from '../services/inboundMessage/inboundOperationError';
import { isAuthFailure } from '../services/inboundMessage/inboundAuthFailure';
import type {
  ProcessInboundMessagesResult,
  ProcessInboundMessagesUseCase,
} from './ProcessInboundMessagesUseCase';
import type {
  InboundMessageOutcome,
  InboundOutcomeBatch,
} from './ProcessInboundMessagesUseCase';
import type {
  InboundServeState,
  NewTaskCapWaitingInboundMessage,
} from './adapter-interfaces/InboundServeStateRepository';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundGmailApi } from './adapter-interfaces/InboundGmailApi';
import type { InboundChatSubscriptionApi } from './adapter-interfaces/InboundChatSubscriptionApi';
import type { InboundServeStateRepository } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundStallIssueRepository } from './adapter-interfaces/InboundStallIssueRepository';
import type { InboundLogWriter } from './adapter-interfaces/InboundLogWriter';
import type { InboundStageTimingWriter } from './adapter-interfaces/InboundStageTimingWriter';
import { inboundStageTimingLine } from '../services/inboundMessage/inboundStageTimingLine';
import type {
  InboundPendingIngestRecordRepository,
  PendingIngestRecord,
} from './adapter-interfaces/InboundPendingIngestRecordRepository';
import type { Clock } from './adapter-interfaces/Clock';
import {
  newTaskCapWaitMilliseconds,
  releaseNewTaskSlot,
  reserveNewTaskSlot,
} from '../services/inboundMessage/newTaskReservation';
import { isRecord } from './isRecord';
import { resolveGmailCalendarDecline } from '../services/inboundMessage/inboundCalendarDeclineGmail';
const ONE_HOUR_IN_MILLISECONDS = 60 * 60 * 1000;
class GmailCalendarDeclineAttachmentFetchError extends Error {}
type InboundStageTimingState = {
  pullStartedAtIso: string | null;
  pullEndedAtIso: string | null;
  lockAcquiredAtIso: string | null;
  candidateSearchStartedAtIso: string | null;
  candidateSearchEndedAtIso: string | null;
  triageStartedAtIso: string | null;
  triageEndedAtIso: string | null;
  githubWrittenAtIso: string | null;
};
type ServeInboundMessagesDependencies = {
  processMessages: {
    execute: (
      input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
    ) => Promise<ProcessInboundMessagesResult>;
    beginCycle?: () => void;
    endCycle?: () => void;
    isProcessed: (messageKey: string) => Promise<boolean>;
    finishRateLimitedMessage?: ProcessInboundMessagesUseCase['finishRateLimitedMessage'];
  };
  project: InboundIngestProjectConfig;
  triageModel: string;
  loadCriteriaText: () => string;
  config: InboundServeConfig;
  pushSubscription: {
    pull(n: string, m: number): Promise<InboundPushDelivery[]>;
    acknowledge(n: string, a: string[]): Promise<void>;
  };
  gmailApi: InboundGmailApi;
  chatSubscriptionApi: InboundChatSubscriptionApi;
  stateRepository: InboundServeStateRepository;
  stallIssueRepository: InboundStallIssueRepository;
  logWriter: InboundLogWriter;
  clock: Clock;
  dryRun: boolean;
  recordIngestResult: (input: {
    outcomes: InboundMessageOutcome[];
    messages: InboundMessage[];
    nowIso: string;
    mayAlreadyBeRecorded?: boolean;
  }) => Promise<void>;
  pendingIngestRecordRepository: InboundPendingIngestRecordRepository;
  stageTimingWriter?: InboundStageTimingWriter;
  triageAvailability?: () => boolean;
  ownerSenderIds?: readonly string[];
};
type PullTiming = { pullStartedAtIso: string; pullEndedAtIso: string };
const isServeInboundMessagesDependencies = (
  value: Record<string, unknown>,
): value is ServeInboundMessagesDependencies =>
  isRecord(value.processMessages) &&
  typeof value.processMessages.execute === 'function' &&
  typeof value.processMessages.isProcessed === 'function' &&
  isRecord(value.project) &&
  typeof value.loadCriteriaText === 'function' &&
  isRecord(value.config) &&
  isRecord(value.pushSubscription) &&
  typeof value.pushSubscription.pull === 'function' &&
  typeof value.pushSubscription.acknowledge === 'function' &&
  isRecord(value.gmailApi) &&
  isRecord(value.chatSubscriptionApi) &&
  isRecord(value.stateRepository) &&
  isRecord(value.stallIssueRepository) &&
  isRecord(value.logWriter) &&
  typeof value.logWriter.write === 'function' &&
  isRecord(value.clock) &&
  typeof value.clock.nowIso === 'function' &&
  typeof value.dryRun === 'boolean' &&
  typeof value.recordIngestResult === 'function' &&
  isRecord(value.pendingIngestRecordRepository);
const NEW_TASK_CAP_WAITING_RETRY_MILLISECONDS = 60000;

const capWaitingKeyOf = (waiting: NewTaskCapWaitingInboundMessage): string =>
  `${waiting.source}:${waiting.message.messageId}`;

export class ServeInboundMessagesUseCase {
  private readonly namedState: InboundServeStateRepository;
  private readonly namedStall: InboundStallIssueRepository;
  private readonly d: ServeInboundMessagesDependencies;
  constructor(d: Partial<ServeInboundMessagesDependencies>) {
    if (!isRecord(d) || !isServeInboundMessagesDependencies(d))
      throw new Error('invalid inbound serve dependencies');
    this.d = d;
    this.chatConstructionTimeIso = this.d.clock.nowIso();
    this.namedState = namedServeStateRepository(this.d.stateRepository);
    this.namedStall = namedStallIssueRepository(this.d.stallIssueRepository);
  }
  private async gmailInboundMessageOf(
    raw: GmailMessageResource,
    messageId: string,
  ): Promise<InboundMessage | null> {
    let decline: InboundMessage | null;
    try {
      decline = await resolveGmailCalendarDecline({
        gmailMessage: raw,
        observedAtIso: this.d.clock.nowIso(),
        config: this.d.config.calendarDecline ?? null,
        fetchAttachment: async (attachmentMessageId, attachmentId) => {
          try {
            if (this.d.gmailApi.getAttachment === undefined)
              throw new Error('Gmail attachment fetch unavailable');
            return await this.d.gmailApi.getAttachment(
              attachmentMessageId,
              attachmentId,
            );
          } catch (error: unknown) {
            const reason =
              error instanceof Error ? error.message : String(error);
            throw new GmailCalendarDeclineAttachmentFetchError(reason);
          }
        },
      });
    } catch (error: unknown) {
      if (!(error instanceof GmailCalendarDeclineAttachmentFetchError))
        throw error;
      const reason = error instanceof Error ? error.message : String(error);
      this.d.logWriter.write(
        `Gmail calendar decline attachment fetch failed for ${messageId}: ${redactInboundReason(reason)}`,
      );
      if (!this.d.dryRun)
        this.namedState.update((current) => {
          const earlierRetry = (current.gmailPendingRetries ?? []).find(
            (retry) => retry.messageId === messageId,
          );
          return {
            gmailPendingRetries: [
              ...(current.gmailPendingRetries ?? []).filter(
                (retry) => retry.messageId !== messageId,
              ),
              {
                messageId,
                firstFailedAtIso:
                  earlierRetry?.firstFailedAtIso ?? this.d.clock.nowIso(),
              },
            ],
          };
        });
      return null;
    }
    return decline ?? gmailMessageToInboundMessageWithThreadHeaders(raw);
  }
  private processInbound(
    input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
  ): Promise<ProcessInboundMessagesResult> {
    return withInboundOperation('Inbound message processing', null, () =>
      this.d.processMessages.execute(input),
    );
  }
  private writeStageTiming(input: {
    line: string;
    source: 'gmail' | 'chat';
    messageId: string;
  }): void {
    if (this.d.stageTimingWriter === undefined) return;
    try {
      this.d.stageTimingWriter.write(input.line);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.d.logWriter.write(
        `${JSON.stringify({
          outcome: 'stageTimingWriteFailed',
          source: input.source,
          messageId: input.messageId,
          reason: redactInboundReason(reason),
        })}\n`,
      );
    }
  }
  private readonly chatConstructionTimeIso: string;
  private readonly lastErrors: Record<'gmail' | 'chat', string | null> = {
    gmail: null,
    chat: null,
  };
  noteFailure(source: 'gmail' | 'chat', error: unknown): void {
    this.lastErrors[source] = (
      error instanceof Error ? error.message : String(error)
    ).slice(0, 300);
  }
  private async gmailCycle(
    s: InboundServeState,
    deliveries: InboundPushDelivery[],
    sweep: boolean,
    excludedMessageIds: Set<string> = new Set(),
  ): Promise<GmailCycle> {
    const notifications = deliveries.map((delivery) => ({
      delivery,
      notification: withInboundOperationSync('Gmail push parse', null, () =>
        parseGmailPushNotification(delivery.dataBase64),
      ),
    }));
    if (this.d.dryRun)
      for (const n of notifications)
        this.d.logWriter.write(
          `dryRun Gmail notification historyId=${n.notification.historyId} publishTime=${n.delivery.publishTimeIso}`,
        );
    let start = s.gmailHistoryId;
    let baseline: string | null = null;
    let cursorObtainedAtIso: string | null = null;
    let baselineCursorObtainedAtIso: string | null = null;
    if (start === null) {
      if (sweep) return emptyGmailCycle(null, false);
      cursorObtainedAtIso = this.d.clock.nowIso();
      baselineCursorObtainedAtIso = cursorObtainedAtIso;
      baseline = await withInboundOperation('Gmail profile read', null, () =>
        this.d.gmailApi.currentHistoryId(),
      );
      start = baseline;
      this.d.logWriter.write(`Gmail history baseline: ${baseline}`);
      const baselineValue = baseline;
      const skipped = notifications.filter((n) =>
        historyAtOrBefore(n.notification.historyId, baselineValue),
      ).length;
      if (skipped > 0)
        this.d.logWriter.write(`skipped ${skipped} Gmail notification(s)`);
    }
    if (notifications.length === 0 && !sweep)
      return {
        ...emptyGmailCycle(baseline ?? null, baseline !== null),
        baseline,
        cursorObtainedAtIso,
        baselineCursorObtainedAtIso,
      };
    cursorObtainedAtIso = this.d.clock.nowIso();
    const h = await withInboundOperation('Gmail history list', null, () =>
      this.d.gmailApi.listHistoryMessageIds(start),
    );
    const historyFetchedAtIso =
      this.d.stageTimingWriter === undefined ? null : this.d.clock.nowIso();
    let ids: string[];
    let otherMessageIds = new Set<string>();
    let cursor: string;
    if (h.kind === 'historyExpired') {
      cursorObtainedAtIso = this.d.clock.nowIso();
      cursor = await withInboundOperation('Gmail profile read', null, () =>
        this.d.gmailApi.currentHistoryId(),
      );
      ids = await withInboundOperation('Gmail message list', null, () =>
        this.d.gmailApi.listMessageIdsSince(
          s.gmailMessagesListedAtIso ?? s.serviceStartedAtIso,
        ),
      );
    } else {
      otherMessageIds = new Set(h.otherMessageIds ?? []);
      ids = [...h.messageIds, ...(h.otherMessageIds ?? [])];
      cursor = h.historyId;
    }
    if (this.d.dryRun)
      this.d.logWriter.write(
        `dryRun Gmail history from ${start} lists ${ids.length} message(s)`,
      );
    const listFloorMilliseconds = Date.parse(
      s.gmailListFloorIso ?? s.serviceStartedAtIso,
    );
    const otherMessageThresholdMilliseconds =
      Date.parse(
        baselineCursorObtainedAtIso ??
          s.gmailHistoryCursorObtainedAtIso ??
          s.gmailMessagesListedAtIso ??
          s.serviceStartedAtIso,
      ) - ONE_HOUR_IN_MILLISECONDS;
    const messages: InboundMessage[] = [];
    for (const id of ids) {
      if (excludedMessageIds.has(id)) continue;
      if ((s.gmailGoneMessageIds ?? []).includes(id)) continue;
      const raw = await withInboundOperation('Gmail message get', id, () =>
        this.d.gmailApi.getMessage(id),
      );
      if (raw === null) {
        this.d.logWriter.write(
          `skipped Gmail message ${id}: no longer in the mailbox`,
        );
        if (!this.d.dryRun)
          this.namedState.update((current) => ({
            gmailGoneMessageIds: [
              ...new Set([...(current.gmailGoneMessageIds ?? []), id]),
            ],
          }));
      } else {
        const message = await this.gmailInboundMessageOf(raw, id);
        if (message === null) continue;
        const isOtherMessage = otherMessageIds.has(id);
        const isWithinOtherMessageThreshold =
          !isOtherMessage ||
          (typeof raw.internalDate === 'string' &&
            Number(raw.internalDate) >= otherMessageThresholdMilliseconds);
        if (
          (typeof raw.internalDate !== 'string' && !isOtherMessage) ||
          (Date.parse(message.sentAtIso) >= listFloorMilliseconds &&
            isWithinOtherMessageThreshold)
        )
          messages.push(message);
      }
    }
    const skipped =
      baseline === null
        ? []
        : notifications.filter((n) =>
            historyAtOrBefore(n.notification.historyId, baseline),
          );
    const processableDeliveries =
      baseline === null
        ? deliveries
        : notifications
            .filter(
              (n) => !historyAtOrBefore(n.notification.historyId, baseline),
            )
            .map((n) => n.delivery);
    return {
      units: [
        {
          ackIds: skipped.map((n) => n.delivery.ackId),
          publishTimeIso:
            skipped[0]?.delivery.publishTimeIso ?? this.d.clock.nowIso(),
          messages: [],
        },
        {
          ackIds: processableDeliveries.map((delivery) => delivery.ackId),
          publishTimeIso:
            processableDeliveries[0]?.publishTimeIso ?? this.d.clock.nowIso(),
          messages: baseline !== null && this.d.dryRun ? [] : messages,
        },
      ],
      cursor,
      listed: true,
      baseline,
      cursorObtainedAtIso,
      baselineCursorObtainedAtIso,
      historyFetchedAtIso,
    };
  }
  private chatCycle(
    deliveries: InboundPushDelivery[],
    baseline: string | null,
  ): Unit[] {
    let skippedCount = 0;
    const units = deliveries.map((delivery) => {
      const data = withInboundOperationSync('Chat event parse', null, () =>
        parseChatPayload(delivery.dataBase64),
      );
      const m = chatMessageEventToInboundMessage(
        { ceType: delivery.attributes['ce-type'] ?? '', data },
        this.d.config.chat.mailboxUserName,
      );
      const skipped =
        baseline !== null &&
        m !== null &&
        Number.isFinite(Date.parse(m.sentAtIso)) &&
        Number.isFinite(Date.parse(baseline)) &&
        Date.parse(m.sentAtIso) < Date.parse(baseline);
      if (skipped) skippedCount += 1;
      return {
        ackIds: [delivery.ackId],
        publishTimeIso: delivery.publishTimeIso,
        messages: skipped || m === null ? [] : [m],
      };
    });
    if (skippedCount > 0)
      this.d.logWriter.write(`skipped ${skippedCount} Chat notification(s)`);
    return units;
  }
  private readonly activeDeliveryCycles: Record<'gmail' | 'chat', number> = {
    gmail: 0,
    chat: 0,
  };
  private readonly activeSweeps: Record<'gmail' | 'chat', boolean> = {
    gmail: false,
    chat: false,
  };
  private readonly cycleGateWaiters: Record<'gmail' | 'chat', (() => void)[]> =
    { gmail: [], chat: [] };
  private readonly cycleGateWaiterSweeps: Record<'gmail' | 'chat', boolean[]> =
    { gmail: [], chat: [] };
  private readonly commitLocks: Record<'gmail' | 'chat', Promise<void>> = {
    gmail: Promise.resolve(),
    chat: Promise.resolve(),
  };
  private readonly commitBlocked: Record<'gmail' | 'chat', boolean> = {
    gmail: false,
    chat: false,
  };
  private readonly inFlightMessageIds: Record<
    'gmail' | 'chat',
    Map<string, Promise<boolean>>
  > = {
    gmail: new Map(),
    chat: new Map(),
  };
  private readonly runningCycleDones: Record<
    'gmail' | 'chat',
    Set<Promise<void>>
  > = {
    gmail: new Set(),
    chat: new Set(),
  };
  private async acquireCycleGate(
    source: 'gmail' | 'chat',
    sweep: boolean,
  ): Promise<() => void> {
    await new Promise<void>((resolve) => {
      this.cycleGateWaiters[source].push(resolve);
      this.cycleGateWaiterSweeps[source].push(sweep);
      this.pumpCycleGate(source);
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (sweep) this.activeSweeps[source] = false;
      else this.activeDeliveryCycles[source] -= 1;
      this.pumpCycleGate(source);
    };
  }
  private pumpCycleGate(source: 'gmail' | 'chat'): void {
    const waiterIndex = this.cycleGateWaiterSweeps[source].findIndex(
      (isSweep) =>
        isSweep
          ? !this.activeSweeps[source]
          : this.activeDeliveryCycles[source] < 2,
    );
    if (waiterIndex < 0) return;
    const [waiter] = this.cycleGateWaiters[source].splice(waiterIndex, 1);
    const [isSweep] = this.cycleGateWaiterSweeps[source].splice(waiterIndex, 1);
    if (isSweep) this.activeSweeps[source] = true;
    else this.activeDeliveryCycles[source] += 1;
    waiter();
    this.pumpCycleGate(source);
  }
  private searchRateLimitedUntilMilliseconds: number | null = null;
  private readonly pendingIngestRecords: PendingIngestRecord[] = [];
  private pendingIngestRecordsLoaded = false;
  private pendingIngestRecordsLoadPromise: Promise<
    PendingIngestRecord[]
  > | null = null;
  private pendingIngestRecordsSavePromise: Promise<void> = Promise.resolve();
  private readonly dryRunReservations: string[] = [];
  private process(
    deliveries: InboundPushDelivery[],
    source: 'gmail' | 'chat',
    sweep = false,
    receivedAtIso = this.d.clock.nowIso(),
    pullTiming?: PullTiming,
  ): Promise<void> {
    return this.processExclusive(
      deliveries,
      source,
      sweep,
      receivedAtIso,
      pullTiming,
    );
  }
  private async processExclusive(
    deliveries: InboundPushDelivery[],
    source: 'gmail' | 'chat',
    sweep: boolean,
    receivedAtIso: string,
    pullTiming?: PullTiming,
  ): Promise<void> {
    const initialState = this.namedState.load();
    const initialSuccessTime =
      source === 'gmail'
        ? initialState.gmailLastSuccessAtIso
        : initialState.chatLastSuccessAtIso;
    const previousCommit = this.commitLocks[source];
    const cycleMessageIds = new Set<string>();
    const cycleFinishedMessageIds = new Set<string>();
    const cycleAlreadyProcessedMessageIds = new Set<string>();
    const cycleProcessingFailed = { value: false };
    const cyclePersistedIngestFailure = { value: false };
    const cycleSuccessTime: { value: string | null } = { value: null };
    let releaseCommit: () => void = () => undefined;
    this.commitLocks[source] = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    let markCycleDone: () => void = () => undefined;
    const cycleDone = new Promise<void>((resolve) => {
      markCycleDone = resolve;
    });
    const earlierRunningCycleDones = [...this.runningCycleDones[source]];
    this.runningCycleDones[source].add(cycleDone);
    try {
      await this.processExclusiveCycle(
        deliveries,
        source,
        sweep,
        receivedAtIso,
        pullTiming,
        previousCommit,
        releaseCommit,
        cycleMessageIds,
        cycleFinishedMessageIds,
        cycleAlreadyProcessedMessageIds,
        new Set<string>(),
        new Set<string>(),
        cycleProcessingFailed,
        cyclePersistedIngestFailure,
        cycleSuccessTime,
      );
      if (cycleMessageIds.size === 0)
        await Promise.all(earlierRunningCycleDones);
    } catch (error: unknown) {
      releaseCommit();
      this.commitBlocked[source] = true;
      if (!this.d.dryRun)
        this.namedState.update((current) => {
          const currentSuccessTime =
            source === 'gmail'
              ? current.gmailLastSuccessAtIso
              : current.chatLastSuccessAtIso;
          if (
            currentSuccessTime !== initialSuccessTime &&
            currentSuccessTime !== cycleSuccessTime.value
          )
            return {};
          if (source !== 'gmail' || cyclePersistedIngestFailure.value)
            return source === 'gmail'
              ? { gmailLastSuccessAtIso: initialSuccessTime }
              : { chatLastSuccessAtIso: initialSuccessTime };
          const pendingRetries = new Map(
            (current.gmailPendingRetries ?? [])
              .filter((retry) => !cycleFinishedMessageIds.has(retry.messageId))
              .map((retry) => [retry.messageId, retry]),
          );
          if (!cycleProcessingFailed.value)
            return {
              gmailLastSuccessAtIso: initialSuccessTime,
              gmailPendingRetries: [...pendingRetries.values()],
            };
          const firstFailedAtIso = this.d.clock.nowIso();
          for (const messageId of cycleMessageIds) {
            if (cycleFinishedMessageIds.has(messageId)) continue;
            if (cycleAlreadyProcessedMessageIds.has(messageId)) continue;
            pendingRetries.set(
              messageId,
              pendingRetries.get(messageId) ?? {
                messageId,
                firstFailedAtIso,
              },
            );
          }
          return {
            gmailLastSuccessAtIso: initialSuccessTime,
            gmailPendingRetries: [...pendingRetries.values()],
          };
        });
      throw error;
    } finally {
      this.runningCycleDones[source].delete(cycleDone);
      markCycleDone();
    }
  }
  private recordCycleSuccess(source: 'gmail' | 'chat'): void {
    if (this.d.dryRun) return;
    const nowIso = this.d.clock.nowIso();
    this.namedState.update(() =>
      source === 'gmail'
        ? { gmailLastSuccessAtIso: nowIso }
        : { chatLastSuccessAtIso: nowIso },
    );
  }
  private setHeldDeliveryKeys(source: 'gmail' | 'chat', keys: string[]): void {
    if (this.d.dryRun) return;
    const current = this.namedState.load();
    const currentKeys =
      source === 'gmail'
        ? (current.gmailHeldDeliveryKeys ?? [])
        : (current.chatHeldDeliveryKeys ?? []);
    if (
      currentKeys.length === keys.length &&
      currentKeys.every((key, index) => key === keys[index])
    )
      return;
    this.namedState.update(() =>
      source === 'gmail'
        ? { gmailHeldDeliveryKeys: keys }
        : { chatHeldDeliveryKeys: keys },
    );
  }
  private async processExclusiveCycle(
    deliveries: InboundPushDelivery[],
    source: 'gmail' | 'chat',
    sweep: boolean,
    receivedAtIso: string,
    pullTiming?: PullTiming,
    previousCommit: Promise<void> = Promise.resolve(),
    releaseCommit: () => void = () => undefined,
    cycleMessageIds: Set<string> = new Set(),
    cycleFinishedMessageIds: Set<string> = new Set(),
    cycleAlreadyProcessedMessageIds: Set<string> = new Set(),
    pendingRetryMessageIds: Set<string> = new Set(),
    drainedMarkedMessageKeys: Set<string> = new Set(),
    cycleProcessingFailed: { value: boolean } = { value: false },
    cyclePersistedIngestFailure: { value: boolean } = { value: false },
    cycleSuccessTime: { value: string | null } = { value: null },
  ): Promise<void> {
    this.d.processMessages.beginCycle?.();
    const releaseCycleGate = await this.acquireCycleGate(source, sweep);
    const claimSettlers = new Map<string, (succeeded: boolean) => void>();
    const settleClaims = (messageIds: string[], succeeded: boolean): void => {
      for (const messageId of messageIds) {
        const settle = claimSettlers.get(messageId);
        if (settle === undefined) continue;
        claimSettlers.delete(messageId);
        settle(succeeded);
      }
    };
    try {
      const state = this.namedState.load();
      const heldDeliveryKeysAtStart =
        source === 'gmail'
          ? (state.gmailHeldDeliveryKeys ?? [])
          : (state.chatHeldDeliveryKeys ?? []);
      const heldDeliveriesPending = heldDeliveryKeysAtStart.length > 0;
      const emptyCycle =
        deliveries.length === 0 && !sweep && !heldDeliveriesPending;
      if (this.d.triageAvailability?.() === false) {
        if (emptyCycle) {
          this.recordCycleSuccess(source);
          return;
        }
        if (deliveries.length > 0)
          this.setHeldDeliveryKeys(source, [
            ...new Set([
              ...heldDeliveryKeysAtStart,
              ...deliveries.map(heldDeliveryKey),
            ]),
          ]);
        this.d.logWriter.write(
          'inbound triage is unavailable; messages are left pending',
        );
        return;
      }
      const searchWaitMilliseconds = this.searchRateLimitWaitMilliseconds();
      if (searchWaitMilliseconds > 0) {
        if (!sweep) {
          if (
            source === 'chat' &&
            state.chatBaselineAtIso === null &&
            state.chatLastSuccessAtIso === null &&
            !this.d.dryRun
          )
            this.namedState.update(() => ({
              chatBaselineAtIso: this.chatConstructionTimeIso,
            }));
          this.recordCycleSuccess(source);
          if (deliveries.length === 0) return;
        }
        if (deliveries.length > 0)
          this.setHeldDeliveryKeys(source, [
            ...new Set([
              ...heldDeliveryKeysAtStart,
              ...deliveries.map(heldDeliveryKey),
            ]),
          ]);
        this.d.logWriter.write(
          `inbound ${source} serve holding ${deliveries.length} delivery(ies) for ${searchWaitMilliseconds} ms until the search rate limit resets`,
        );
        return;
      }
      const s = this.namedState.load();
      if (source === 'gmail')
        for (const retry of s.gmailPendingRetries ?? [])
          pendingRetryMessageIds.add(retry.messageId);
      let chatBaseline = s.chatBaselineAtIso;
      if (
        source === 'chat' &&
        chatBaseline === null &&
        s.chatLastSuccessAtIso === null
      ) {
        chatBaseline = this.chatConstructionTimeIso;
        if (!this.d.dryRun)
          this.namedState.update(() => ({
            chatBaselineAtIso: chatBaseline,
          }));
      }
      let units: Unit[];
      let cursor: string | null = null;
      let listed = false;
      let gmailBaseline: string | null = null;
      let gmailHistoryCursorObtainedAtIso: string | null = null;
      let historyFetchedAtIso: string | null = null;
      const pendingFetchFailures: { messageId: string; reason: string }[] = [];
      if (source === 'gmail') {
        const consumedCodeHolds = s.consumedCodeHolds ?? [];
        const pendingRetries = s.gmailPendingRetries ?? [];
        const rechecked =
          source === 'gmail'
            ? await this.recheckConsumedCodeHolds(consumedCodeHolds)
            : { units: [], excludedMessageIds: new Set<string>() };
        const excludedMessageIds = new Set([
          ...rechecked.excludedMessageIds,
          ...pendingRetries.map((retry) => retry.messageId),
          ...(s.newTaskCapWaiting ?? [])
            .filter((waiting) => waiting.source === 'gmail')
            .map((waiting) => waiting.message.messageId),
        ]);
        const cycle = await this.gmailCycle(
          s,
          deliveries,
          sweep,
          excludedMessageIds,
        );
        units = [...cycle.units, ...rechecked.units];
        const pendingMessages: InboundMessage[] = [];
        for (const retry of pendingRetries) {
          let raw: GmailMessageResource | null;
          try {
            raw = await withInboundOperation(
              'Gmail message get',
              retry.messageId,
              () => this.d.gmailApi.getMessage(retry.messageId),
            );
          } catch (error: unknown) {
            const reason =
              error instanceof Error ? error.message : String(error);
            this.d.logWriter.write(
              `Gmail message get failed for pending message ${retry.messageId}: ${redactInboundReason(reason)}`,
            );
            pendingFetchFailures.push({ messageId: retry.messageId, reason });
            continue;
          }
          if (raw === null) {
            this.d.logWriter.write(
              `skipped Gmail message ${retry.messageId}: no longer in the mailbox`,
            );
            if (!this.d.dryRun)
              this.namedState.update((current) => ({
                gmailPendingRetries: (current.gmailPendingRetries ?? []).filter(
                  (currentRetry) => currentRetry.messageId !== retry.messageId,
                ),
              }));
          } else {
            const message = await this.gmailInboundMessageOf(
              raw,
              retry.messageId,
            );
            if (message !== null) pendingMessages.push(message);
          }
        }
        if (pendingMessages.length > 0) {
          const deliveryUnitIndex = units
            .map((unit) => unit.ackIds.length > 0)
            .lastIndexOf(true);
          const index =
            deliveryUnitIndex === -1 ? units.length - 1 : deliveryUnitIndex;
          units =
            units.length === 0
              ? [
                  {
                    ackIds: [],
                    publishTimeIso: this.d.clock.nowIso(),
                    messages: pendingMessages,
                  },
                ]
              : units.map((unit, unitIndex) =>
                  unitIndex === index
                    ? {
                        ...unit,
                        messages: [...pendingMessages, ...unit.messages],
                      }
                    : unit,
                );
        }
        cursor = cycle.cursor;
        listed = cycle.listed;
        gmailBaseline = cycle.baseline;
        gmailHistoryCursorObtainedAtIso = cycle.cursorObtainedAtIso;
        historyFetchedAtIso = cycle.historyFetchedAtIso;
        if (gmailBaseline !== null && !this.d.dryRun)
          this.namedState.update(() => ({
            gmailHistoryId: gmailBaseline,
            gmailHistoryCursorObtainedAtIso: cycle.baselineCursorObtainedAtIso,
          }));
      } else {
        units = this.chatCycle(deliveries, chatBaseline);
      }
      let gmailLabelIds: Record<string, string> | null = null;
      if (
        source === 'gmail' &&
        (this.d.config.gmail.consumedCodeNotice !== undefined ||
          this.d.config.gmail.dmarcAggregateAllPassSkip) &&
        units.some((unit) => unit.messages.length > 0) &&
        !this.d.dryRun
      ) {
        const names = [
          ...(this.d.config.gmail.consumedCodeNotice === undefined
            ? []
            : [this.d.config.gmail.consumedCodeNotice.labelName]),
          ...Object.values(this.d.config.gmail.receivedLabelNames),
        ];
        gmailLabelIds = await withInboundOperation(
          'Gmail label ensure',
          null,
          () => this.d.gmailApi.ensureLabelIds([...new Set(names)]),
        );
      }
      if (source === 'gmail')
        units = await this.prepareGmailUnits(units, gmailLabelIds);
      let all = true;
      const ack: string[] = [];
      const deferredAcks: {
        ackIds: string[];
        claimWaits: Promise<boolean>[];
        unitOk: boolean;
      }[] = [];
      let rateLimited = false;
      let searchRateLimited = false;
      let cycleProcessedSuccessfully = false;
      let cycleFailed = pendingFetchFailures.length > 0;
      const restoreCycleSuccessTime = (): void => {
        if (this.d.dryRun || cycleSuccessTime.value === null) return;
        this.namedState.update((current) => {
          const currentSuccessTime =
            source === 'gmail'
              ? current.gmailLastSuccessAtIso
              : current.chatLastSuccessAtIso;
          if (currentSuccessTime !== cycleSuccessTime.value) return {};
          return source === 'gmail'
            ? { gmailLastSuccessAtIso: s.gmailLastSuccessAtIso }
            : { chatLastSuccessAtIso: s.chatLastSuccessAtIso };
        });
      };
      const markCycleFailed = (): void => {
        if (cycleFailed) return;
        cycleFailed = true;
        restoreCycleSuccessTime();
      };
      const triageFailure: {
        first: { messageKey: string; reason: string } | null;
      } = { first: null };
      const reservations: string[] = [];
      const labelFailures: GmailLabelFailure[] = [];
      const pendingLabelsAtPassStart =
        source === 'gmail' ? (s.gmailPendingLabels ?? []) : [];
      const reserveNewTask = (): boolean => {
        const now = this.d.clock.nowIso();
        if (this.d.dryRun) {
          const result = reserveNewTaskSlot(
            this.dryRunReservations,
            now,
            this.d.project.maxNewTasksPer10Minutes ?? 5,
          );
          if (!result.reserved) return false;
          reservations.push(now);
          this.dryRunReservations.splice(
            0,
            this.dryRunReservations.length,
            ...result.reservations,
          );
          return true;
        }
        let reserved = false;
        this.namedState.update((current) => {
          const result = reserveNewTaskSlot(
            current.recentNewTaskCreatedAtIso,
            now,
            this.d.project.maxNewTasksPer10Minutes ?? 5,
          );
          reserved = result.reserved;
          return { recentNewTaskCreatedAtIso: result.reservations };
        });
        if (!reserved) return false;
        reservations.push(now);
        return true;
      };
      const releaseNewTaskReservation = (): void => {
        const reservation = reservations.pop();
        if (reservation === undefined) return;
        if (this.d.dryRun) {
          this.dryRunReservations.splice(
            0,
            this.dryRunReservations.length,
            ...releaseNewTaskSlot(this.dryRunReservations, reservation),
          );
          return;
        }
        this.namedState.update((current) => {
          const recent = releaseNewTaskSlot(
            current.recentNewTaskCreatedAtIso,
            reservation,
          );
          return recent === current.recentNewTaskCreatedAtIso
            ? {}
            : { recentNewTaskCreatedAtIso: recent };
        });
      };
      if (!this.d.dryRun && !this.pendingIngestRecordsLoaded) {
        if (this.pendingIngestRecordsLoadPromise === null) {
          this.pendingIngestRecordsLoadPromise = withInboundOperation(
            'Ingest record persistence',
            null,
            () => this.d.pendingIngestRecordRepository.load(),
          );
        }
        try {
          const records = await this.pendingIngestRecordsLoadPromise;
          if (!this.pendingIngestRecordsLoaded) {
            this.pendingIngestRecords.push(...records);
            this.pendingIngestRecordsLoaded = true;
          }
        } catch (error) {
          this.pendingIngestRecordsLoadPromise = null;
          throw error;
        }
      }
      if (!this.d.dryRun && this.pendingIngestRecords.length > 0) {
        const pending = this.pendingIngestRecords.filter(
          (record) =>
            source === 'gmail' || record.markedMessageKey === undefined,
        );
        const retained =
          source === 'gmail'
            ? []
            : this.pendingIngestRecords.filter(
                (record) => record.markedMessageKey !== undefined,
              );
        this.pendingIngestRecords.splice(
          0,
          this.pendingIngestRecords.length,
          ...retained,
        );
        for (let index = 0; index < pending.length; index += 1) {
          const record = pending[index];
          if (
            record.markedMessageKey !== undefined &&
            (source !== 'gmail' ||
              !(await this.d.processMessages.isProcessed(
                record.markedMessageKey,
              )))
          ) {
            this.pendingIngestRecords.push(record);
            continue;
          }
          try {
            await this.persistIngestRecord(
              record,
              record.markedMessageKey === undefined
                ? {}
                : { mayAlreadyBeRecorded: true },
            );
            if (record.markedMessageKey !== undefined)
              drainedMarkedMessageKeys.add(record.markedMessageKey);
          } catch (error) {
            this.pendingIngestRecords.push(...pending.slice(index));
            await this.savePendingIngestRecords();
            throw error;
          }
        }
        await this.savePendingIngestRecords();
      }
      for (const unit of units) {
        for (const message of unit.messages) {
          const skipReason = inboundMessageSkipReason(
            message,
            this.d.project.skipLabelIds,
          );
          if (skipReason !== null && !this.isOwnerAnswer(message))
            this.d.logWriter.write(
              inboundSkipLogLine({
                source: 'gmail',
                messageId: message.messageId,
                reason: skipReason,
                dryRun: this.d.dryRun,
              }),
            );
        }
        const waitingMessageIds = new Set(
          (this.namedState.load().newTaskCapWaiting ?? [])
            .filter((waiting) => waiting.source === source)
            .map((waiting) => waiting.message.messageId),
        );
        const candidates = unit.messages.filter(
          (m) =>
            !waitingMessageIds.has(m.messageId) &&
            (!isSkippedInboundMessage(m, this.d.project.skipLabelIds) ||
              this.isOwnerAnswer(m)),
        );
        if (candidates.length === 0) {
          for (const message of unit.messages) {
            this.writeStageTiming({
              source,
              messageId: message.messageId,
              line: inboundStageTimingLine({
                source,
                messageId: message.messageId,
                publishTimeIso: unit.publishTimeIso,
                receivedAtIso,
                historyFetchedAtIso,
                pullStartedAtIso: pullTiming?.pullStartedAtIso ?? null,
                pullEndedAtIso: pullTiming?.pullEndedAtIso ?? null,
                lockAcquiredAtIso:
                  this.d.stageTimingWriter === undefined
                    ? null
                    : this.d.clock.nowIso(),
                candidateSearchStartedAtIso: null,
                candidateSearchEndedAtIso: null,
                triageStartedAtIso: null,
                triageEndedAtIso: null,
                githubWrittenAtIso: null,
                outcome: 'skipped',
                dryRun: this.d.dryRun,
              }),
            });
          }
          ack.push(...unit.ackIds);
          if (!this.d.dryRun && unit.messages.length > 0) {
            const messageIds = new Set(
              unit.messages.map((message) => message.messageId),
            );
            this.namedState.update((current) => ({
              consumedCodeHolds: (current.consumedCodeHolds ?? []).filter(
                (hold) => !messageIds.has(hold.messageId),
              ),
              ...(source === 'gmail'
                ? {
                    gmailPendingRetries: (
                      current.gmailPendingRetries ?? []
                    ).filter((retry) => !messageIds.has(retry.messageId)),
                  }
                : {}),
            }));
          }
          continue;
        }
        const claimWaits: Promise<boolean>[] = [];
        const processable: InboundMessage[] = [];
        const newlyClaimedMessageIds: string[] = [];
        for (const message of candidates) {
          const claim = this.inFlightMessageIds[source].get(message.messageId);
          if (claim !== undefined && !cycleMessageIds.has(message.messageId)) {
            claimWaits.push(claim);
            continue;
          }
          processable.push(message);
          if (claim === undefined) {
            newlyClaimedMessageIds.push(message.messageId);
            cycleMessageIds.add(message.messageId);
            this.inFlightMessageIds[source].set(
              message.messageId,
              new Promise<boolean>((resolve) => {
                claimSettlers.set(message.messageId, resolve);
              }),
            );
          }
        }
        if (processable.length === 0) {
          deferredAcks.push({ ackIds: unit.ackIds, claimWaits, unitOk: true });
          continue;
        }
        let unitOk = true;
        const handedOverMessageKeys = new Set<string>();
        const appliedOutcomes = new Set<InboundMessageOutcome>();
        const stageTimingByMessageKey = new Map<
          string,
          InboundStageTimingState
        >(
          processable.map((message): [string, InboundStageTimingState] => [
            `${message.channel}:${message.messageId}`,
            {
              triageStartedAtIso: null,
              triageEndedAtIso: null,
              githubWrittenAtIso: null,
              pullStartedAtIso: pullTiming?.pullStartedAtIso ?? null,
              pullEndedAtIso: pullTiming?.pullEndedAtIso ?? null,
              lockAcquiredAtIso:
                this.d.stageTimingWriter === undefined
                  ? null
                  : this.d.clock.nowIso(),
              candidateSearchStartedAtIso: null,
              candidateSearchEndedAtIso: null,
            },
          ]),
        );
        const applyBatchOutcomes = async (
          batch: InboundOutcomeBatch,
        ): Promise<void> => {
          for (const outcome of batch.outcomes) appliedOutcomes.add(outcome);
          const unitOutcomes =
            source === 'chat'
              ? batch.outcomes.filter((outcome) =>
                  unit.messages.some(
                    (message) =>
                      `${message.channel}:${message.messageId}` ===
                      outcome.messageKey,
                  ),
                )
              : batch.outcomes;
          if (!this.d.dryRun && unitOutcomes.length > 0) {
            const ingestRecord = {
              outcomes: unitOutcomes,
              messages: batch.messages,
              nowIso: this.d.clock.nowIso(),
            };
            try {
              await this.persistIngestRecord({
                outcomes: ingestRecord.outcomes,
                messages: ingestRecord.messages,
                nowIso: ingestRecord.nowIso,
              });
            } catch (error) {
              cyclePersistedIngestFailure.value = true;
              await this.removePendingIngestRecordsForMarkedMessageKeys(
                new Set(unitOutcomes.map((outcome) => outcome.messageKey)),
              );
              this.pendingIngestRecords.push(ingestRecord);
              await this.savePendingIngestRecords();
              throw error;
            }
            const retryableMessageKeys = new Set(
              unitOutcomes
                .filter(
                  (outcome) =>
                    (outcome.outcome === 'rateLimited' &&
                      !handedOverMessageKeys.has(outcome.messageKey)) ||
                    outcome.outcome === 'searchRateLimited' ||
                    outcome.outcome === 'failed' ||
                    outcome.outcome === 'unjudged',
                )
                .map((outcome) => outcome.messageKey),
            );
            for (const outcome of unitOutcomes) {
              if (
                source === 'gmail' &&
                !retryableMessageKeys.has(outcome.messageKey) &&
                outcome.messageKey.startsWith('gmail:') &&
                unit.messages.some(
                  (message) =>
                    `${message.channel}:${message.messageId}` ===
                    outcome.messageKey,
                )
              )
                cycleFinishedMessageIds.add(
                  outcome.messageKey.slice('gmail:'.length),
                );
            }
            await this.removePendingIngestRecordsForMarkedMessageKeys(
              new Set(unitOutcomes.map((outcome) => outcome.messageKey)),
            );
          }
          for (const o of unitOutcomes) {
            const attemptKey = o.messageKey;
            if (
              o.outcome !== 'rateLimited' &&
              o.outcome !== 'searchRateLimited' &&
              o.outcome !== 'failed' &&
              o.outcome !== 'unjudged'
            )
              cycleProcessedSuccessfully = true;
            if (o.outcome === 'rateLimited') {
              if (!handedOverMessageKeys.has(o.messageKey)) {
                all = false;
                unitOk = false;
              }
              rateLimited = true;
            } else if (o.outcome === 'searchRateLimited') {
              all = false;
              unitOk = false;
              searchRateLimited = true;
              this.noteSearchRateLimit(o.resetAtEpochSeconds);
            } else if (o.outcome === 'failed' || o.outcome === 'unjudged') {
              unitOk = false;
              markCycleFailed();
              triageFailure.first ??= {
                messageKey: attemptKey,
                reason:
                  o.outcome === 'failed'
                    ? o.reason
                    : 'triage returned no judgement for this message',
              };
            }
            const msg = unit.messages.find(
              (x) => `${x.channel}:${x.messageId}` === o.messageKey,
            );
            if (!msg) continue;
            if (
              !this.d.dryRun &&
              source === 'gmail' &&
              o.messageKey.startsWith('gmail:')
            ) {
              const messageId = o.messageKey.slice('gmail:'.length);
              this.namedState.update((current) => {
                const pending = current.gmailPendingRetries ?? [];
                if (o.outcome === 'failed' || o.outcome === 'unjudged') {
                  if (pending.some((retry) => retry.messageId === messageId))
                    return {};
                  return {
                    gmailPendingRetries: [
                      ...pending,
                      {
                        messageId,
                        firstFailedAtIso: this.d.clock.nowIso(),
                      },
                    ],
                  };
                }
                if (
                  (o.outcome === 'rateLimited' &&
                    !handedOverMessageKeys.has(o.messageKey)) ||
                  o.outcome === 'searchRateLimited'
                )
                  return {};
                if (
                  unitOutcomes.some(
                    (unitOutcome) =>
                      unitOutcome.messageKey === o.messageKey &&
                      ((unitOutcome.outcome === 'rateLimited' &&
                        !handedOverMessageKeys.has(unitOutcome.messageKey)) ||
                        unitOutcome.outcome === 'searchRateLimited' ||
                        unitOutcome.outcome === 'failed' ||
                        unitOutcome.outcome === 'unjudged'),
                  )
                )
                  return {};
                return {
                  gmailPendingRetries: pending.filter(
                    (retry) => retry.messageId !== messageId,
                  ),
                };
              });
            }
            const name =
              source === 'gmail' ? this.gmailLabelNameOf(o.outcome) : null;
            if (name && !this.d.dryRun) {
              const failure = await this.applyGmailReceivedLabel(
                msg.messageId,
                name,
                gmailLabelIds,
              );
              if (failure !== null) {
                unitOk = false;
                markCycleFailed();
                labelFailures.push(failure);
              }
            }
            this.d.logWriter.write(
              inboundServeLogLine({
                source,
                messageId: msg.messageId,
                receivedAtIso: msg.sentAtIso,
                publishTimeIso: unit.publishTimeIso,
                processedAtIso: this.d.clock.nowIso(),
                outcome: o.outcome,
                ...(o.outcome === 'failed' ||
                o.outcome === 'unjudged' ||
                o.outcome === 'searchRateLimited'
                  ? { reason: o.reason }
                  : {}),
                triageInputTokens: batch.triageUsages[0]?.inputTokens ?? 0,
                triageOutputTokens: batch.triageUsages[0]?.outputTokens ?? 0,
                dryRun: this.d.dryRun,
              }),
            );
            const timingMessage = processable.find(
              (message) =>
                `${message.channel}:${message.messageId}` === o.messageKey,
            );
            const timing = stageTimingByMessageKey.get(o.messageKey);
            if (
              timingMessage !== undefined &&
              timing !== undefined &&
              !handedOverMessageKeys.has(o.messageKey)
            )
              this.writeStageTiming({
                source,
                messageId: timingMessage.messageId,
                line: inboundStageTimingLine({
                  source,
                  messageId: timingMessage.messageId,
                  publishTimeIso: unit.publishTimeIso,
                  receivedAtIso,
                  historyFetchedAtIso,
                  pullStartedAtIso: pullTiming?.pullStartedAtIso ?? null,
                  pullEndedAtIso: pullTiming?.pullEndedAtIso ?? null,
                  lockAcquiredAtIso: timing.lockAcquiredAtIso,
                  candidateSearchStartedAtIso:
                    timing.candidateSearchStartedAtIso,
                  candidateSearchEndedAtIso: timing.candidateSearchEndedAtIso,
                  triageStartedAtIso: timing.triageStartedAtIso,
                  triageEndedAtIso: timing.triageEndedAtIso,
                  githubWrittenAtIso: timing.githubWrittenAtIso,
                  outcome: o.outcome,
                  dryRun: this.d.dryRun,
                }),
              });
            if (
              !this.d.dryRun &&
              o.outcome !== 'rateLimited' &&
              o.outcome !== 'searchRateLimited' &&
              o.outcome !== 'failed' &&
              o.outcome !== 'unjudged' &&
              o.messageKey.startsWith('gmail:') &&
              (unit.releasedHoldMessageIds ?? []).includes(
                o.messageKey.slice('gmail:'.length),
              )
            ) {
              const messageId = o.messageKey.slice('gmail:'.length);
              this.namedState.update((current) => ({
                consumedCodeHolds: (current.consumedCodeHolds ?? []).filter(
                  (hold) => hold.messageId !== messageId,
                ),
              }));
            }
          }
        };
        const result = unit.precomputedOutcomes
          ? { outcomes: unit.precomputedOutcomes, triageUsages: [] }
          : await this.processInbound({
              project: this.d.project,
              triageModel: this.d.triageModel,
              criteriaText: this.d.loadCriteriaText(),
              messages: processable,
              onAlreadyProcessed: async (messageKey) => {
                if (!messageKey.startsWith('gmail:')) return;
                const messageId = messageKey.slice('gmail:'.length);
                cycleAlreadyProcessedMessageIds.add(messageId);
                if (
                  pendingRetryMessageIds.has(messageId) &&
                  !this.d.dryRun &&
                  !drainedMarkedMessageKeys.has(messageKey) &&
                  !this.pendingIngestRecords.some(
                    (record) => record.markedMessageKey === messageKey,
                  )
                ) {
                  const message = unit.messages.find(
                    (candidate) =>
                      `${candidate.channel}:${candidate.messageId}` ===
                      messageKey,
                  );
                  if (message !== undefined) {
                    await this.enqueuePendingIngestRecord({
                      outcomes: [
                        {
                          messageKey,
                          outcome: 'recordedWithoutDestination',
                        },
                      ],
                      messages: [message],
                      nowIso: this.d.clock.nowIso(),
                      markedMessageKey: messageKey,
                    });
                    this.d.logWriter.write(
                      `Gmail pending retry record queued for a processed message: ${messageId}`,
                    );
                  }
                }
                if (!this.d.dryRun)
                  this.namedState.update((current) => ({
                    gmailPendingRetries: (
                      current.gmailPendingRetries ?? []
                    ).filter((retry) => retry.messageId !== messageId),
                  }));
              },
              onBeforeProcessedMark: async (messageKey, messageOutcomes) => {
                if (this.d.dryRun || !messageKey.startsWith('gmail:')) return;
                const message = unit.messages.find(
                  (candidate) =>
                    `${candidate.channel}:${candidate.messageId}` ===
                    messageKey,
                );
                if (message === undefined) return;
                await this.enqueuePendingIngestRecord({
                  outcomes: [...messageOutcomes],
                  messages: [message],
                  nowIso: this.d.clock.nowIso(),
                  markedMessageKey: messageKey,
                });
                for (const outcome of messageOutcomes) {
                  const labelName = this.gmailLabelNameOf(outcome.outcome);
                  if (labelName === null) continue;
                  this.markGmailLabelPending({
                    messageId: messageKey.slice('gmail:'.length),
                    labelName,
                  });
                }
              },
              reserveNewTask,
              releaseNewTaskReservation,
              onMessageSucceeded: () => {
                if (!this.d.dryRun && !cycleFailed) {
                  const successTime = this.d.clock.nowIso();
                  cycleSuccessTime.value = successTime;
                  this.namedState.update(() =>
                    source === 'gmail'
                      ? { gmailLastSuccessAtIso: successTime }
                      : { chatLastSuccessAtIso: successTime },
                  );
                }
              },
              onTriageStarted: (messageKeys) => {
                for (const messageKey of messageKeys) {
                  const timing = stageTimingByMessageKey.get(messageKey);
                  if (
                    timing !== undefined &&
                    timing.triageStartedAtIso === null
                  )
                    timing.triageStartedAtIso = this.d.clock.nowIso();
                }
              },
              onTriageEnded: (messageKeys) => {
                for (const messageKey of messageKeys) {
                  const timing = stageTimingByMessageKey.get(messageKey);
                  if (timing !== undefined)
                    timing.triageEndedAtIso = this.d.clock.nowIso();
                }
              },
              onLockAcquired: (messageKeys) => {
                const timestamp = this.d.clock.nowIso();
                for (const messageKey of messageKeys) {
                  const timing = stageTimingByMessageKey.get(messageKey);
                  if (timing !== undefined)
                    timing.lockAcquiredAtIso = timestamp;
                }
              },
              onCandidateSearchStarted: (messageKey) => {
                const timing = stageTimingByMessageKey.get(messageKey);
                if (timing !== undefined)
                  timing.candidateSearchStartedAtIso = this.d.clock.nowIso();
              },
              onCandidateSearchEnded: (messageKey) => {
                const timing = stageTimingByMessageKey.get(messageKey);
                if (timing !== undefined)
                  timing.candidateSearchEndedAtIso = this.d.clock.nowIso();
              },
              onGithubWritten: (messageKey) => {
                if (this.d.dryRun) return;
                const timing = stageTimingByMessageKey.get(messageKey);
                if (timing !== undefined)
                  timing.githubWrittenAtIso = this.d.clock.nowIso();
              },
              ...(this.d.dryRun ||
              this.d.processMessages.finishRateLimitedMessage === undefined
                ? {}
                : {
                    onRateLimited: async (
                      message,
                      judgement,
                      sentRecordTasks,
                    ) => {
                      const messageKey = `${message.channel}:${message.messageId}`;
                      const timing = stageTimingByMessageKey.get(messageKey);
                      this.namedState.update((current) => ({
                        newTaskCapWaiting: [
                          ...(current.newTaskCapWaiting ?? []).filter(
                            (waiting) =>
                              capWaitingKeyOf(waiting) !==
                              `${source}:${message.messageId}`,
                          ),
                          {
                            message,
                            judgement,
                            sentRecordTasks: sentRecordTasks.map((task) => ({
                              issueUrl: task.issueUrl,
                              title: task.title,
                            })),
                            writtenIssueUrls: null,
                            source,
                            publishTimeIso: unit.publishTimeIso,
                            receivedAtIso,
                            historyFetchedAtIso,
                            pullStartedAtIso:
                              pullTiming?.pullStartedAtIso ?? null,
                            pullEndedAtIso: pullTiming?.pullEndedAtIso ?? null,
                            lockAcquiredAtIso:
                              timing?.lockAcquiredAtIso ?? null,
                            candidateSearchStartedAtIso:
                              timing?.candidateSearchStartedAtIso ?? null,
                            candidateSearchEndedAtIso:
                              timing?.candidateSearchEndedAtIso ?? null,
                            triageStartedAtIso:
                              timing?.triageStartedAtIso ?? null,
                            triageEndedAtIso: timing?.triageEndedAtIso ?? null,
                            waitStartedAtIso: this.d.clock.nowIso(),
                          },
                        ],
                      }));
                      handedOverMessageKeys.add(messageKey);
                    },
                  }),
              onBatchOutcomes: applyBatchOutcomes,
            }).catch((error: unknown) => {
              if (!cyclePersistedIngestFailure.value)
                cycleProcessingFailed.value = true;
              throw error;
            });
        await applyBatchOutcomes({
          messages: processable,
          outcomes: result.outcomes.filter(
            (outcome) => !appliedOutcomes.has(outcome),
          ),
          triageUsages: result.triageUsages,
        });
        if (searchRateLimited && !this.d.dryRun) {
          const currentHeldDeliveryKeys =
            source === 'gmail'
              ? (this.namedState.load().gmailHeldDeliveryKeys ?? [])
              : (this.namedState.load().chatHeldDeliveryKeys ?? []);
          this.setHeldDeliveryKeys(source, [
            ...new Set([
              ...currentHeldDeliveryKeys,
              ...deliveries.map(heldDeliveryKey),
            ]),
          ]);
          break;
        }
        settleClaims(newlyClaimedMessageIds, unitOk);
        if (claimWaits.length > 0)
          deferredAcks.push({ ackIds: unit.ackIds, claimWaits, unitOk });
        else if (unitOk) ack.push(...unit.ackIds);
      }
      settleClaims([...cycleMessageIds], false);
      if (source === 'gmail' && !this.d.dryRun)
        labelFailures.push(
          ...(await this.retryPendingGmailLabels(
            pendingLabelsAtPassStart,
            labelFailures,
          )),
        );
      if (labelFailures.length > 0) markCycleFailed();
      releaseCycleGate();
      for (const deferred of deferredAcks) {
        const claimOutcomes = await Promise.all(deferred.claimWaits);
        if (deferred.unitOk && claimOutcomes.every((succeeded) => succeeded))
          ack.push(...deferred.ackIds);
        else {
          all = false;
          markCycleFailed();
        }
      }
      const ackIds = ack.filter((id) => id.length > 0);
      if (sweep) await previousCommit;
      const currentState = this.namedState.load();
      const hasRetryableEarlierCycle = this.commitBlocked[source];
      const hasRetryForEarlierCycle =
        source === 'gmail'
          ? (currentState.gmailPendingRetries ?? []).length > 0
          : (currentState.chatHeldDeliveryKeys ?? []).length > 0;
      const commitAllowed =
        !hasRetryableEarlierCycle || !hasRetryForEarlierCycle || cycleFailed;
      if (!cycleFailed && !hasRetryForEarlierCycle) {
        this.commitBlocked[source] = false;
      }
      if (cycleFailed) this.commitBlocked[source] = true;
      if (!this.d.dryRun && ackIds.length > 0) {
        await withInboundOperation('Pub/Sub acknowledge', null, () =>
          this.d.pushSubscription.acknowledge(
            source === 'gmail'
              ? this.d.config.gmail.subscriptionName
              : this.d.config.chat.subscriptionPullName,
            ackIds,
          ),
        );
        const currentHeldDeliveryKeys =
          source === 'gmail'
            ? (this.namedState.load().gmailHeldDeliveryKeys ?? [])
            : (this.namedState.load().chatHeldDeliveryKeys ?? []);
        const acknowledgedDeliveryKeys = new Set(
          deliveries
            .filter((delivery) => ackIds.includes(delivery.ackId))
            .map(heldDeliveryKey),
        );
        this.setHeldDeliveryKeys(
          source,
          currentHeldDeliveryKeys.filter(
            (key) => !acknowledgedDeliveryKeys.has(key),
          ),
        );
      }
      if (
        !this.d.dryRun &&
        commitAllowed &&
        (all || (!cycleFailed && cycleProcessedSuccessfully))
      ) {
        const n =
          !cycleFailed &&
          (cycleProcessedSuccessfully || !rateLimited) &&
          !(deliveries.length === 0 && !sweep && heldDeliveriesPending)
            ? this.d.clock.nowIso()
            : null;
        this.namedState.update((current) =>
          source === 'gmail'
            ? (() => {
                const advancedHistoryId = advanceHistoryId(
                  current.gmailHistoryId,
                  cursor,
                );
                return {
                  ...(all ? { gmailHistoryId: advancedHistoryId } : {}),
                  ...(n === null ? {} : { gmailLastSuccessAtIso: n }),
                  ...(all &&
                  advancedHistoryId !== current.gmailHistoryId &&
                  gmailHistoryCursorObtainedAtIso !== null
                    ? { gmailHistoryCursorObtainedAtIso }
                    : {}),
                  ...(all
                    ? {
                        ...(listed
                          ? { gmailMessagesListedAtIso: this.d.clock.nowIso() }
                          : {}),
                        ...(sweep
                          ? { lastSweepAtIso: this.d.clock.nowIso() }
                          : {}),
                      }
                    : {}),
                };
              })()
            : {
                ...(n === null ? {} : { chatLastSuccessAtIso: n }),
              },
        );
        this.lastErrors[source] = null;
      }
      if (
        !this.d.dryRun &&
        !commitAllowed &&
        !cycleFailed &&
        cycleProcessedSuccessfully
      )
        this.namedState.update(() =>
          source === 'gmail'
            ? { gmailLastSuccessAtIso: this.d.clock.nowIso() }
            : { chatLastSuccessAtIso: this.d.clock.nowIso() },
        );
      releaseCommit();
      if (rateLimited) {
        if (!this.d.dryRun) {
          await this.reportRateLimit();
        }
        this.d.logWriter.write('dryRun inbound message rate limit exceeded');
      }
      if (triageFailure.first !== null && !this.d.dryRun)
        throw new Error(
          `triage failed for message ${triageFailure.first.messageKey}: ${redactInboundReason(triageFailure.first.reason)}`,
        );
      const [firstPendingFetchFailure] = pendingFetchFailures;
      if (firstPendingFetchFailure !== undefined && !this.d.dryRun)
        throw new Error(
          `Gmail message get failed for pending message ${pendingFetchFailures.map((failure) => failure.messageId).join(', ')}: ${redactInboundReason(firstPendingFetchFailure.reason)}`,
        );
      const [firstLabelFailure] = labelFailures;
      if (firstLabelFailure !== undefined && !this.d.dryRun) {
        const authenticationFailure = labelFailures.find((failure) =>
          isAuthFailure(inboundOperationCause(failure.error)),
        );
        const cause = inboundOperationCause(
          (authenticationFailure ?? firstLabelFailure).error,
        );
        const message = `Gmail label failed for ${labelFailures.length} message(s): ${labelFailures
          .map(
            (failure) =>
              `${failure.messageId} (label ${failure.labelName}, label ID ${failure.labelId ?? 'unresolved'}): ${redactInboundReason(failure.reason)}`,
          )
          .join('; ')}`;
        throw new InboundOperationError(
          'Gmail label failure',
          null,
          cause,
          message,
        );
      }
    } finally {
      this.d.processMessages.endCycle?.();
      settleClaims([...cycleMessageIds], false);
      for (const messageId of cycleMessageIds)
        this.inFlightMessageIds[source].delete(messageId);
      releaseCommit();
      releaseCycleGate();
    }
  }
  private async applyGmailReceivedLabel(
    messageId: string,
    name: string,
    knownLabelIds: Record<string, string> | null,
  ) {
    let attemptedLabelId: string | null = null;
    try {
      const labelIds = await withInboundOperation(
        'Gmail label ensure',
        messageId,
        () =>
          knownLabelIds === null || knownLabelIds[name] === undefined
            ? this.d.gmailApi.ensureLabelIds([name])
            : Promise.resolve(knownLabelIds),
      );
      const appliedLabelId: string | undefined = labelIds[name];
      if (appliedLabelId) {
        attemptedLabelId = appliedLabelId;
        await withInboundOperation('Gmail label modify', messageId, () =>
          this.d.gmailApi.addLabel(messageId, appliedLabelId),
        );
        this.clearGmailPendingLabel(messageId, name);
      }
      return null;
    } catch (error: unknown) {
      const failure = this.logGmailLabelFailure(error, {
        messageId,
        labelName: name,
        labelId: attemptedLabelId,
      });
      this.markGmailLabelPending(failure);
      return failure;
    }
  }

  private logGmailLabelFailure(
    error: unknown,
    target: { messageId: string; labelName: string; labelId: string | null },
  ): GmailLabelFailure {
    const reason = error instanceof Error ? error.message : String(error);
    this.d.logWriter.write(
      `Gmail label failed for message ${target.messageId} (label ${target.labelName}, label ID ${target.labelId ?? 'unresolved'}): ${redactInboundReason(reason)}`,
    );
    return { ...target, reason, error };
  }
  private hasGmailPendingLabel(label: PendingGmailLabel): boolean {
    return (this.namedState.load().gmailPendingLabels ?? []).some((entry) =>
      isSameGmailLabel(entry, label),
    );
  }
  private clearGmailPendingLabel(messageId: string, labelName: string): void {
    const label = { messageId, labelName };
    if (!this.hasGmailPendingLabel(label)) return;
    this.namedState.update((current) => ({
      gmailPendingLabels: (current.gmailPendingLabels ?? []).filter(
        (entry) => !isSameGmailLabel(entry, label),
      ),
    }));
  }
  private gmailLabelNameOf(
    outcome: InboundMessageOutcome['outcome'],
  ): string | null {
    return gmailLabelNameForOutcome(
      outcome,
      this.d.config.gmail.receivedLabelNames,
    );
  }
  private markGmailLabelPending(failure: PendingGmailLabel): void {
    this.namedState.update((current) => {
      const pending = (current.gmailPendingLabels ?? []).filter(
        (entry) =>
          !(
            entry.messageId === failure.messageId &&
            entry.labelName === failure.labelName
          ),
      );
      return {
        gmailPendingLabels: [
          ...pending,
          {
            messageId: failure.messageId,
            labelName: failure.labelName,
            firstFailedAtIso: this.d.clock.nowIso(),
          },
        ],
      };
    });
  }
  private async retryPendingGmailLabels(
    pendingLabelsAtPassStart: PendingGmailLabel[],
    failuresInThisPass: GmailLabelFailure[],
  ): Promise<GmailLabelFailure[]> {
    const failures: GmailLabelFailure[] = [];
    for (const pending of pendingLabelsAtPassStart) {
      if (
        failuresInThisPass.some((failure) =>
          isSameGmailLabel(failure, pending),
        ) ||
        !this.hasGmailPendingLabel(pending)
      )
        continue;
      let attemptedLabelId: string | null = null;
      try {
        const labelIds = await withInboundOperation(
          'Gmail label ensure',
          pending.messageId,
          () => this.d.gmailApi.ensureLabelIds([pending.labelName]),
        );
        const appliedLabelId: string | undefined = labelIds[pending.labelName];
        if (!appliedLabelId)
          throw new Error(
            `Gmail returned no ID for label ${pending.labelName}`,
          );
        attemptedLabelId = appliedLabelId;
        await withInboundOperation(
          'Gmail label modify',
          pending.messageId,
          () => this.d.gmailApi.addLabel(pending.messageId, appliedLabelId),
        );
        this.clearGmailPendingLabel(pending.messageId, pending.labelName);
      } catch (error: unknown) {
        failures.push(
          this.logGmailLabelFailure(error, {
            messageId: pending.messageId,
            labelName: pending.labelName,
            labelId: attemptedLabelId,
          }),
        );
      }
    }
    return failures;
  }
  private isOwnerAnswer(message: InboundMessage): boolean {
    const ownerSenderIds = this.d.ownerSenderIds ?? [];
    return (
      ownerSenderIds.length > 0 &&
      inboundThreadAnswerOf(message, ownerSenderIds) !== null
    );
  }
  private persistIngestRecord(
    input: {
      outcomes: InboundMessageOutcome[];
      messages: InboundMessage[];
      nowIso: string;
    },
    options: { mayAlreadyBeRecorded?: boolean } = {},
  ): Promise<void> {
    return withInboundOperation('Ingest record persistence', null, () =>
      this.d.recordIngestResult({ ...input, ...options }),
    );
  }
  private async recheckConsumedCodeHolds(
    holds: { messageId: string; dueAtIso: string }[],
  ): Promise<{ units: Unit[]; excludedMessageIds: Set<string> }> {
    const notice = this.d.config.gmail.consumedCodeNotice;
    if (holds.length === 0)
      return { units: [], excludedMessageIds: new Set<string>() };
    const nowMilliseconds = Date.parse(this.d.clock.nowIso());
    const due = holds.filter(
      (hold) =>
        notice === undefined || Date.parse(hold.dueAtIso) <= nowMilliseconds,
    );
    const excludedMessageIds = new Set(
      (notice === undefined ? due : holds).map((hold) => hold.messageId),
    );
    if (due.length === 0) return { units: [], excludedMessageIds };
    const dueIds = new Set(due.map((hold) => hold.messageId));
    const messages: InboundMessage[] = [];
    for (const hold of due) {
      const raw = await withInboundOperation(
        'Gmail message get',
        hold.messageId,
        () => this.d.gmailApi.getMessage(hold.messageId),
      );
      if (raw !== null) {
        const message = await this.gmailInboundMessageOf(raw, hold.messageId);
        if (message !== null) messages.push(message);
      } else if (!this.d.dryRun)
        this.namedState.update((current) => ({
          consumedCodeHolds: (current.consumedCodeHolds ?? []).filter(
            (currentHold) => currentHold.messageId !== hold.messageId,
          ),
        }));
    }
    return {
      units:
        messages.length === 0
          ? []
          : [
              {
                ackIds: [],
                publishTimeIso: this.d.clock.nowIso(),
                messages,
                recheckedMessageIds: dueIds,
                releasedHoldMessageIds: messages.map(
                  (message) => message.messageId,
                ),
              },
            ],
      excludedMessageIds,
    };
  }
  private async dmarcAllPassOutcomeOf(
    message: InboundMessage,
  ): Promise<InboundMessageOutcome | null> {
    const raw = await this.d.gmailApi.getMessage(message.messageId);
    type GmailPart = Exclude<
      NonNullable<
        NonNullable<GmailMessageResource['payload']>['parts']
      >[number],
      undefined
    >;
    const parts: GmailPart[] = [];
    const collect = (part: GmailPart): void => {
      parts.push(part);
      for (const child of part.parts ?? [])
        if (child !== undefined) collect(child);
    };
    if (raw?.payload !== undefined) collect(raw.payload);
    const attachment = parts.find(
      (part) =>
        (part.filename?.endsWith('.xml') ||
          part.filename?.endsWith('.xml.gz') ||
          part.filename?.endsWith('.zip')) &&
        part.body?.attachmentId !== undefined,
    );
    if (attachment === undefined) {
      this.d.logWriter.write(
        `DMARC aggregate parse failure messageId=${message.messageId} reason=attachmentMissing`,
      );
      return null;
    }
    const attachmentId = attachment.body?.attachmentId;
    const attachmentFilename = attachment.filename;
    if (attachmentId === undefined || attachmentFilename === undefined) {
      this.d.logWriter.write(
        `DMARC aggregate parse failure messageId=${message.messageId} reason=attachmentMissing`,
      );
      return null;
    }
    let bytes: Buffer;
    try {
      if (this.d.gmailApi.getAttachment === undefined)
        throw new Error('Gmail attachment fetch unavailable');
      bytes = await this.d.gmailApi.getAttachment(
        message.messageId,
        attachmentId,
      );
    } catch (error) {
      this.d.logWriter.write(
        `DMARC aggregate parse failure messageId=${message.messageId} reason=${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
    const extracted = extractDmarcReportXml(attachmentFilename, bytes);
    if (extracted.kind === 'error') {
      this.d.logWriter.write(
        `DMARC aggregate parse failure messageId=${message.messageId} reason=${extracted.reason}`,
      );
      return null;
    }
    const classified = classifyDmarcAggregateXml(extracted.xml);
    if (classified.kind === 'unparseable') {
      this.d.logWriter.write(
        `DMARC aggregate parse failure messageId=${message.messageId} reason=${classified.reason}`,
      );
      return null;
    }
    if (classified.kind === 'notAllPass') return null;
    return {
      messageKey: `gmail:${message.messageId}`,
      outcome: 'dmarcAggregateAllPass',
    };
  }
  async prepareGmailUnits(
    units: Unit[],
    gmailLabelIds: Record<string, string> | null,
  ): Promise<Unit[]> {
    const notice = this.d.config.gmail.consumedCodeNotice;
    if (notice === undefined && !this.d.config.gmail.dmarcAggregateAllPassSkip)
      return units;
    const nowMilliseconds = Date.parse(this.d.clock.nowIso());
    const holdByMessageId = new Map(
      (this.namedState.load().consumedCodeHolds ?? []).map((hold) => [
        hold.messageId,
        hold,
      ]),
    );
    const preparedUnits: Unit[] = [];
    for (const unit of units) {
      const messages: InboundMessage[] = [];
      const precomputedOutcomes: InboundMessageOutcome[] = [];
      const rechecked = unit.recheckedMessageIds ?? new Set<string>();
      for (const message of unit.messages) {
        const matches =
          notice?.subjectIncludesAny.some((entry) =>
            message.subject
              .toLocaleLowerCase()
              .includes(entry.toLocaleLowerCase()),
          ) ?? false;
        if (matches) {
          const consumedLabelId =
            notice === undefined
              ? undefined
              : gmailLabelIds?.[notice.labelName];
          if (
            consumedLabelId !== undefined &&
            message.labelIds.includes(consumedLabelId)
          ) {
            precomputedOutcomes.push({
              messageKey: `gmail:${message.messageId}`,
              outcome: 'consumedByAgent',
            });
            continue;
          }
          if (notice !== undefined) {
            const dueAtMilliseconds =
              Date.parse(message.sentAtIso) + notice.waitMinutes * 60_000;
            if (
              !rechecked.has(message.messageId) &&
              dueAtMilliseconds > nowMilliseconds
            ) {
              const dueAtIso = new Date(dueAtMilliseconds).toISOString();
              if (!this.d.dryRun && !holdByMessageId.has(message.messageId))
                this.namedState.update((current) => ({
                  consumedCodeHolds: [
                    ...(current.consumedCodeHolds ?? []),
                    { messageId: message.messageId, dueAtIso },
                  ],
                }));
              continue;
            }
          }
        }
        if (
          this.d.config.gmail.dmarcAggregateAllPassSkip &&
          isDmarcAggregateReportSubject(message.subject)
        ) {
          const outcome = await this.dmarcAllPassOutcomeOf(message);
          if (outcome !== null) {
            precomputedOutcomes.push(outcome);
            continue;
          }
        }
        messages.push(message);
      }
      if (messages.length > 0) preparedUnits.push({ ...unit, messages });
      if (precomputedOutcomes.length > 0)
        preparedUnits.push({
          ...unit,
          ackIds: messages.length > 0 ? [] : unit.ackIds,
          messages: unit.messages.filter((message) =>
            precomputedOutcomes.some(
              (outcome) => outcome.messageKey === `gmail:${message.messageId}`,
            ),
          ),
          precomputedOutcomes,
        });
      if (messages.length === 0 && precomputedOutcomes.length === 0)
        preparedUnits.push({ ...unit, messages: [] });
    }
    return preparedUnits;
  }
  private async enqueuePendingIngestRecord(
    record: PendingIngestRecord,
  ): Promise<void> {
    if (record.markedMessageKey !== undefined) {
      const remaining = this.pendingIngestRecords.filter(
        (pendingRecord) =>
          pendingRecord.markedMessageKey !== record.markedMessageKey,
      );
      this.pendingIngestRecords.splice(
        0,
        this.pendingIngestRecords.length,
        ...remaining,
      );
    }
    this.pendingIngestRecords.push(record);
    await this.savePendingIngestRecords();
  }
  private async removePendingIngestRecordsForMarkedMessageKeys(
    messageKeys: ReadonlySet<string>,
  ): Promise<void> {
    const remaining = this.pendingIngestRecords.filter(
      (record) =>
        record.markedMessageKey === undefined ||
        !messageKeys.has(record.markedMessageKey),
    );
    if (remaining.length === this.pendingIngestRecords.length) return;
    this.pendingIngestRecords.splice(
      0,
      this.pendingIngestRecords.length,
      ...remaining,
    );
    await this.savePendingIngestRecords();
  }
  private async savePendingIngestRecords(): Promise<void> {
    const savePromise = this.pendingIngestRecordsSavePromise.then(() =>
      withInboundOperation('Ingest record persistence', null, () =>
        this.d.pendingIngestRecordRepository.save([
          ...this.pendingIngestRecords,
        ]),
      ),
    );
    this.pendingIngestRecordsSavePromise = savePromise.catch(() => undefined);
    await savePromise;
  }
  searchRateLimitWaitMilliseconds(): number {
    if (this.d.dryRun || this.searchRateLimitedUntilMilliseconds === null)
      return 0;
    return Math.max(
      0,
      this.searchRateLimitedUntilMilliseconds -
        Date.parse(this.d.clock.nowIso()),
    );
  }
  private noteSearchRateLimit(resetAtEpochSeconds: number | null): void {
    const nowMilliseconds = Date.parse(this.d.clock.nowIso());
    this.searchRateLimitedUntilMilliseconds =
      nowMilliseconds +
      searchRateLimitWaitMillisecondsOf({
        resetAtEpochSeconds,
        nowMilliseconds,
      });
  }
  async drainNewTaskCapWaiting(): Promise<number> {
    const finish = this.d.processMessages.finishRateLimitedMessage;
    if (this.d.dryRun || finish === undefined) return 0;
    const attempted = new Set<string>();
    for (;;) {
      const entry = (this.namedState.load().newTaskCapWaiting ?? []).find(
        (waiting) => !attempted.has(capWaitingKeyOf(waiting)),
      );
      if (entry === undefined) break;
      const nowIso = this.d.clock.nowIso();
      let reserved = false;
      this.namedState.update((current) => {
        const result = reserveNewTaskSlot(
          current.recentNewTaskCreatedAtIso,
          nowIso,
          this.d.project.maxNewTasksPer10Minutes ?? 5,
        );
        reserved = result.reserved;
        return result.reserved
          ? { recentNewTaskCreatedAtIso: result.reservations }
          : {};
      });
      if (!reserved) return this.newTaskCapWaitMilliseconds();
      attempted.add(capWaitingKeyOf(entry));
      let created = false;
      try {
        const result = await finish({
          message: entry.message,
          judgement: entry.judgement,
          project: this.d.project,
          sentRecordTasks: entry.sentRecordTasks,
          writtenIssueUrls: entry.writtenIssueUrls,
          reserveNewTask: () => true,
        });
        created = result.outcomes[0]?.outcome === 'taskCreated';
        await this.recordNewTaskCapWaitingResult(entry, result);
      } catch (error: unknown) {
        this.d.logWriter.write(
          `new-task cap waiting message failed: ${redactInboundReason(error instanceof Error ? error.message : String(error))}`,
        );
      } finally {
        if (!created)
          this.namedState.update((current) => ({
            recentNewTaskCreatedAtIso: releaseNewTaskSlot(
              current.recentNewTaskCreatedAtIso,
              nowIso,
            ),
          }));
      }
    }
    return (this.namedState.load().newTaskCapWaiting ?? []).length > 0
      ? NEW_TASK_CAP_WAITING_RETRY_MILLISECONDS
      : 0;
  }

  private async recordNewTaskCapWaitingResult(
    entry: NewTaskCapWaitingInboundMessage,
    result: {
      outcomes: InboundMessageOutcome[];
      writtenIssueUrls: string[] | null;
    },
  ): Promise<void> {
    const nowIso = this.d.clock.nowIso();
    const record = {
      outcomes: result.outcomes,
      messages: [entry.message],
      nowIso,
    };
    try {
      if (result.writtenIssueUrls !== null)
        await this.persistIngestRecord(record);
    } catch (error: unknown) {
      this.d.logWriter.write(
        `new-task cap waiting ingest record failed: ${redactInboundReason(error instanceof Error ? error.message : String(error))}`,
      );
      this.pendingIngestRecords.push(record);
      await this.savePendingIngestRecords();
    }
    const done =
      result.writtenIssueUrls !== null &&
      !result.outcomes.some(
        (outcome) =>
          outcome.outcome === 'failed' ||
          outcome.outcome === 'searchRateLimited',
      );
    this.namedState.update((current) => ({
      newTaskCapWaiting: (current.newTaskCapWaiting ?? []).flatMap((waiting) =>
        capWaitingKeyOf(waiting) !== capWaitingKeyOf(entry)
          ? [waiting]
          : done
            ? []
            : [{ ...waiting, writtenIssueUrls: result.writtenIssueUrls }],
      ),
    }));
    for (const outcome of result.outcomes) {
      const name =
        entry.source === 'gmail'
          ? this.gmailLabelNameOf(outcome.outcome)
          : null;
      if (name !== null)
        await this.applyGmailReceivedLabel(entry.message.messageId, name, null);
      this.d.logWriter.write(
        inboundServeLogLine({
          source: entry.source,
          messageId: entry.message.messageId,
          receivedAtIso: entry.message.sentAtIso,
          publishTimeIso: entry.publishTimeIso,
          processedAtIso: this.d.clock.nowIso(),
          outcome: outcome.outcome,
          ...(outcome.outcome === 'failed' ||
          outcome.outcome === 'searchRateLimited'
            ? { reason: outcome.reason }
            : {}),
          triageInputTokens: 0,
          triageOutputTokens: 0,
          dryRun: false,
        }),
      );
    }
    const [firstOutcome] = result.outcomes;
    if (!done || firstOutcome === undefined) return;
    const endedAtIso = this.d.clock.nowIso();
    this.writeStageTiming({
      source: entry.source,
      messageId: entry.message.messageId,
      line: inboundStageTimingLine({
        ...entry,
        messageId: entry.message.messageId,
        githubWrittenAtIso: nowIso,
        newTaskCapWaitStartedAtIso: entry.waitStartedAtIso,
        newTaskCapWaitEndedAtIso: endedAtIso,
        outcome: firstOutcome.outcome,
        dryRun: false,
      }),
    });
  }

  newTaskCapWaitMilliseconds(): number {
    if (this.d.dryRun) return 0;
    return newTaskCapWaitMilliseconds(
      this.namedState.load().recentNewTaskCreatedAtIso,
      this.d.clock.nowIso(),
      this.d.project.maxNewTasksPer10Minutes ?? 5,
    );
  }
  private async reportRateLimit(): Promise<void> {
    const title = 'inbound-message ingest rate limit exceeded';
    const open = await this.namedStall.findOpenStallIssueUrl(
      this.d.project.taskRepository,
      title,
    );
    if (open === null)
      await this.namedStall.createStallIssue({
        taskRepository: this.d.project.taskRepository,
        title,
        body: 'New inbound task creation was blocked by the ten-minute rate limit.',
      });
  }
  handleGmailDeliveries(d: InboundPushDelivery[], pullTiming?: PullTiming) {
    return this.process(
      d,
      'gmail',
      false,
      this.d.stageTimingWriter === undefined ? '' : this.d.clock.nowIso(),
      pullTiming,
    );
  }
  handleChatDeliveries(d: InboundPushDelivery[], pullTiming?: PullTiming) {
    return this.process(
      d,
      'chat',
      false,
      this.d.stageTimingWriter === undefined ? '' : this.d.clock.nowIso(),
      pullTiming,
    );
  }
  async renewGmailWatchIfNeeded() {
    const s = this.namedState.load(),
      n = this.d.clock.nowIso();
    if (
      !needsRenewal({
        expiresAtIso: s.gmailWatchExpiresAtIso,
        nowIso: n,
        marginMinutes: GMAIL_WATCH_RENEWAL_MARGIN_MINUTES,
      })
    )
      return;
    if (this.d.dryRun) {
      this.d.logWriter.write('would renew Gmail watch');
      return;
    }
    const r = await this.d.gmailApi.renewWatch(this.d.config.gmail.topicName);
    this.namedState.update(() => ({
      gmailWatchExpiresAtIso: r.expiresAtIso,
    }));
  }
  async ensureChatSubscription() {
    if (this.d.dryRun) {
      this.d.logWriter.write('would renew Chat subscription');
      return;
    }
    const s = this.namedState.load(),
      r = await this.d.chatSubscriptionApi.ensureSubscription({
        existingName: s.chatSubscriptionName,
        expiresAtIso: s.chatSubscriptionExpiresAtIso,
        nowIso: this.d.clock.nowIso(),
        marginMinutes: this.d.config.renewalMarginMinutes,
        targetResource: this.d.config.chat.targetResource,
        eventType: this.d.config.chat.eventType,
        notificationTopicName: this.d.config.chat.notificationTopicName,
      });
    this.namedState.update(() => ({
      chatSubscriptionName: r.name,
      chatSubscriptionExpiresAtIso: r.expireTimeIso,
    }));
  }
  sweepGmail() {
    return this.process([], 'gmail', true);
  }
  async checkStalls() {
    if (this.d.dryRun) {
      this.d.logWriter.write('would create stall issue');
      return;
    }
    const s = this.namedState.load();
    const nowIso = this.d.clock.nowIso();
    const oldestPendingFailureIso = (s.gmailPendingRetries ?? [])
      .map((retry) => retry.firstFailedAtIso)
      .sort((left, right) => Date.parse(left) - Date.parse(right))[0];
    const gmailStalled =
      isSourceStalled({
        lastSuccessAtIso: s.gmailLastSuccessAtIso ?? s.serviceStartedAtIso,
        nowIso,
        thresholdMinutes: this.d.config.stallThresholdMinutes,
      }) ||
      (oldestPendingFailureIso !== undefined &&
        isSourceStalled({
          lastSuccessAtIso: oldestPendingFailureIso,
          nowIso,
          thresholdMinutes: this.d.config.stallThresholdMinutes,
        }));
    const stalledSources = (['gmail', 'chat'] as const).filter((source) =>
      source === 'gmail'
        ? gmailStalled
        : isSourceStalled({
            lastSuccessAtIso: s.chatLastSuccessAtIso ?? s.serviceStartedAtIso,
            nowIso,
            thresholdMinutes: this.d.config.stallThresholdMinutes,
          }),
    );
    if (stalledSources.length === 0) return;
    const open = await this.namedStall.findOpenStallIssueUrl(
      this.d.project.taskRepository,
      stallIssueTitle(),
    );
    if (shouldOpenStallIssue({ stalled: true, openStallIssueUrl: open }))
      await this.namedStall.createStallIssue({
        taskRepository: this.d.project.taskRepository,
        title: stallIssueTitle(),
        body: stallIssueBody(
          stalledSources.map((source) => ({
            source,
            lastError: this.stallIssueLastError(source, s),
          })),
        ),
      });
  }
  private stallIssueLastError(
    source: 'gmail' | 'chat',
    state: InboundServeState,
  ): string | null {
    const heldDeliveryKeys =
      source === 'gmail'
        ? (state.gmailHeldDeliveryKeys ?? [])
        : (state.chatHeldDeliveryKeys ?? []);
    if (
      heldDeliveryKeys.length > 0 &&
      this.searchRateLimitWaitMilliseconds() > 0 &&
      this.searchRateLimitedUntilMilliseconds !== null
    )
      return `deliveries held for the search rate limit until ${new Date(this.searchRateLimitedUntilMilliseconds).toISOString()}`;
    return this.lastErrors[source];
  }
}
const parseChatPayload = (dataBase64: string): unknown =>
  JSON.parse(Buffer.from(dataBase64, 'base64').toString('utf8'));
const namedServeStateRepository = (
  repository: InboundServeStateRepository,
): InboundServeStateRepository => ({
  load: () =>
    withInboundOperationSync('Serve state read', null, () => repository.load()),
  update: (change) =>
    withInboundOperationSync('Serve state write', null, () =>
      repository.update(change),
    ),
});
const namedStallIssueRepository = (
  repository: InboundStallIssueRepository,
): InboundStallIssueRepository => ({
  findOpenStallIssueUrl: (taskRepository, title) =>
    withInboundOperation('GitHub stall issue lookup', null, () =>
      repository.findOpenStallIssueUrl(taskRepository, title),
    ),
  createStallIssue: (input) =>
    withInboundOperation('GitHub stall issue create', null, () =>
      repository.createStallIssue(input),
    ),
});
type PendingGmailLabel = { messageId: string; labelName: string };
type GmailLabelFailure = PendingGmailLabel & {
  labelId: string | null;
  reason: string;
  error: unknown;
};
const isSameGmailLabel = (
  left: PendingGmailLabel,
  right: PendingGmailLabel,
): boolean =>
  left.messageId === right.messageId && left.labelName === right.labelName;

type Unit = {
  ackIds: string[];
  publishTimeIso: string;
  messages: InboundMessage[];
  precomputedOutcomes?: InboundMessageOutcome[];
  recheckedMessageIds?: Set<string>;
  releasedHoldMessageIds?: string[];
};
type GmailCycle = {
  units: Unit[];
  cursor: string | null;
  listed: boolean;
  baseline: string | null;
  cursorObtainedAtIso: string | null;
  baselineCursorObtainedAtIso: string | null;
  historyFetchedAtIso: string | null;
};
const heldDeliveryKey = (delivery: InboundPushDelivery): string =>
  `${delivery.publishTimeIso}|${delivery.dataBase64}`;
const emptyGmailCycle = (
  cursor: string | null,
  listed: boolean,
): GmailCycle => ({
  units: [],
  cursor,
  listed,
  baseline: null,
  cursorObtainedAtIso: null,
  baselineCursorObtainedAtIso: null,
  historyFetchedAtIso: null,
});
const historyAtOrBefore = (historyId: string, baseline: string): boolean => {
  try {
    return BigInt(historyId) <= BigInt(baseline);
  } catch {
    return historyId <= baseline;
  }
};
