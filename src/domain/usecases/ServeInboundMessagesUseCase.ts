import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { isSkippedInboundMessage } from '../services/inboundMessage/inboundMessageSkip';
import { parseGmailPushNotification } from '../services/inboundMessage/inboundGmailPush';
import { gmailMessageToInboundMessage } from '../services/inboundMessage/inboundGmailMessage';
import { chatMessageEventToInboundMessage } from '../services/inboundMessage/inboundChatEvent';
import { labelNameForOutcome } from '../services/inboundMessage/inboundOutcomeLabel';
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
  inboundServeLogLine,
  redactInboundReason,
} from '../services/inboundMessage/inboundServeLogLine';
import { searchRateLimitWaitMillisecondsOf } from '../services/inboundMessage/inboundSearchRateLimit';
import {
  withInboundOperation,
  withInboundOperationSync,
} from '../services/inboundMessage/inboundOperationError';
import type {
  ProcessInboundMessagesResult,
  ProcessInboundMessagesUseCase,
} from './ProcessInboundMessagesUseCase';
import type { InboundMessageOutcome } from './ProcessInboundMessagesUseCase';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundGmailApi } from './adapter-interfaces/InboundGmailApi';
import type { InboundChatSubscriptionApi } from './adapter-interfaces/InboundChatSubscriptionApi';
import type { InboundServeStateRepository } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundStallIssueRepository } from './adapter-interfaces/InboundStallIssueRepository';
import type { InboundLogWriter } from './adapter-interfaces/InboundLogWriter';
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
export class ServeInboundMessagesUseCase {
  private readonly namedState: InboundServeStateRepository;
  private readonly namedStall: InboundStallIssueRepository;
  constructor(
    private readonly d: {
      processMessages: {
        execute: (
          input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
        ) => Promise<ProcessInboundMessagesResult>;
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
      }) => Promise<void>;
      pendingIngestRecordRepository: InboundPendingIngestRecordRepository;
      triageAvailability?: () => boolean;
    },
  ) {
    this.chatConstructionTimeIso = d.clock.nowIso();
    this.namedState = namedServeStateRepository(d.stateRepository);
    this.namedStall = namedStallIssueRepository(d.stallIssueRepository);
  }
  private processInbound(
    input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
  ): Promise<ProcessInboundMessagesResult> {
    return withInboundOperation('Inbound message processing', null, () =>
      this.d.processMessages.execute(input),
    );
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
    if (start === null) {
      if (sweep) return emptyGmailCycle(null, false);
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
      };
    const h = await withInboundOperation('Gmail history list', null, () =>
      this.d.gmailApi.listHistoryMessageIds(start),
    );
    let ids: string[];
    let cursor: string;
    if (h.kind === 'historyExpired') {
      cursor = await withInboundOperation('Gmail profile read', null, () =>
        this.d.gmailApi.currentHistoryId(),
      );
      ids = await withInboundOperation('Gmail message list', null, () =>
        this.d.gmailApi.listMessageIdsSince(
          s.gmailMessagesListedAtIso ?? s.serviceStartedAtIso,
        ),
      );
    } else {
      ids = h.messageIds;
      cursor = h.historyId;
    }
    if (this.d.dryRun)
      this.d.logWriter.write(
        `dryRun Gmail history from ${start} lists ${ids.length} message(s)`,
      );
    const listFloorMilliseconds = Date.parse(
      s.gmailListFloorIso ?? s.serviceStartedAtIso,
    );
    const messages: InboundMessage[] = [];
    for (const id of ids) {
      const raw = await withInboundOperation('Gmail message get', id, () =>
        this.d.gmailApi.getMessage(id),
      );
      if (raw === null) {
        this.d.logWriter.write(
          `skipped Gmail message ${id}: no longer in the mailbox`,
        );
      } else {
        const message = gmailMessageToInboundMessage(raw);
        if (
          typeof raw.internalDate !== 'string' ||
          Date.parse(message.sentAtIso) >= listFloorMilliseconds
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
  private lock: Promise<unknown> = Promise.resolve();
  private searchRateLimitedUntilMilliseconds: number | null = null;
  private readonly pendingIngestRecords: PendingIngestRecord[] = [];
  private pendingIngestRecordsLoaded = false;
  private pendingIngestRecordsLoadPromise: Promise<
    PendingIngestRecord[]
  > | null = null;
  private readonly dryRunReservations: string[] = [];
  private process(
    deliveries: InboundPushDelivery[],
    source: 'gmail' | 'chat',
    sweep = false,
  ): Promise<void> {
    const next = this.lock.then(() =>
      this.processExclusive(deliveries, source, sweep),
    );
    this.lock = next.catch(() => undefined);
    return next;
  }
  private async processExclusive(
    deliveries: InboundPushDelivery[],
    source: 'gmail' | 'chat',
    sweep: boolean,
  ): Promise<void> {
    if (this.d.triageAvailability?.() === false) {
      this.d.logWriter.write(
        'inbound triage is unavailable; messages are left pending',
      );
      return;
    }
    const capWaitMilliseconds = this.newTaskCapWaitMilliseconds();
    if (!this.d.dryRun && capWaitMilliseconds > 0) {
      const freesAt = new Date(
        Date.parse(this.d.clock.nowIso()) + capWaitMilliseconds,
      ).toISOString();
      this.d.logWriter.write(
        `inbound ${source} serve holding ${deliveries.length} delivery(ies) until the new-task cap frees at ${freesAt}`,
      );
      return;
    }
    const searchWaitMilliseconds = this.searchRateLimitWaitMilliseconds();
    if (searchWaitMilliseconds > 0) {
      this.d.logWriter.write(
        `inbound ${source} serve holding ${deliveries.length} delivery(ies) for ${searchWaitMilliseconds} ms until the search rate limit resets`,
      );
      return;
    }
    const s = this.namedState.load();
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
    if (source === 'gmail') {
      const cycle = await this.gmailCycle(s, deliveries, sweep);
      units = cycle.units;
      cursor = cycle.cursor;
      listed = cycle.listed;
      gmailBaseline = cycle.baseline;
      if (gmailBaseline !== null && !this.d.dryRun)
        this.namedState.update(() => ({
          gmailHistoryId: gmailBaseline,
        }));
    } else {
      units = this.chatCycle(deliveries, chatBaseline);
    }
    let all = true;
    const ack: string[] = [];
    let rateLimited = false;
    let searchRateLimited = false;
    let firstTriageFailure: { messageKey: string; reason: string } | null =
      null;
    const reservations: string[] = [];
    const reserveNewTask = (): boolean => {
      const now = this.d.clock.nowIso();
      const current = this.d.dryRun
        ? this.dryRunReservations
        : this.namedState.load().recentNewTaskCreatedAtIso;
      const result = reserveNewTaskSlot(
        current,
        now,
        this.d.project.maxNewTasksPer10Minutes ?? 5,
      );
      if (!result.reserved) return false;
      reservations.push(now);
      if (this.d.dryRun) {
        this.dryRunReservations.splice(
          0,
          this.dryRunReservations.length,
          ...result.reservations,
        );
      } else {
        this.namedState.update(() => ({
          recentNewTaskCreatedAtIso: result.reservations,
        }));
      }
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
        this.pendingIngestRecords.push(
          ...(await this.pendingIngestRecordsLoadPromise),
        );
        this.pendingIngestRecordsLoaded = true;
      } catch (error) {
        this.pendingIngestRecordsLoadPromise = null;
        throw error;
      }
    }
    if (!this.d.dryRun && this.pendingIngestRecords.length > 0) {
      const pending = [...this.pendingIngestRecords];
      this.pendingIngestRecords.length = 0;
      for (let index = 0; index < pending.length; index += 1) {
        try {
          await this.applyGmailResultLabels(pending[index]);
          await this.persistIngestRecord(pending[index]);
        } catch (error) {
          this.pendingIngestRecords.push(...pending.slice(index));
          await this.savePendingIngestRecords();
          throw error;
        }
      }
      await this.savePendingIngestRecords();
    }
    for (const unit of units) {
      const processable = unit.messages.filter(
        (m) => !isSkippedInboundMessage(m, this.d.project.skipLabelIds),
      );
      if (processable.length === 0) {
        if (this.d.dryRun && unit.messages.length > 0)
          this.d.logWriter.write('dryRun skipped inbound message');
        ack.push(...unit.ackIds);
        continue;
      }
      const result = await this.processInbound({
        project: this.d.project,
        triageModel: this.d.triageModel,
        criteriaText: this.d.loadCriteriaText(),
        messages: processable,
        reserveNewTask,
        releaseNewTaskReservation,
      });
      if (!this.d.dryRun) {
        const ingestRecord = {
          outcomes: result.outcomes,
          messages: processable,
          nowIso: this.d.clock.nowIso(),
        };
        try {
          for (const outcome of result.outcomes) {
            const message = processable.find(
              (candidate) =>
                `${candidate.channel}:${candidate.messageId}` ===
                outcome.messageKey,
            );
            if (message?.channel !== 'gmail') continue;
            if (
              outcome.outcome === 'rateLimited' ||
              outcome.outcome === 'searchRateLimited' ||
              outcome.outcome === 'failed' ||
              outcome.outcome === 'unjudged'
            )
              continue;
            const name = labelNameForOutcome(
              outcome.outcome,
              this.d.config.gmail.receivedLabelNames,
            );
            if (name === null) continue;
            const labelIds = await withInboundOperation(
              'Gmail label ensure',
              message.messageId,
              () => this.d.gmailApi.ensureLabelIds([name]),
            );
            if (labelIds[name])
              await withInboundOperation(
                'Gmail label modify',
                message.messageId,
                () =>
                  this.d.gmailApi.addLabel(message.messageId, labelIds[name]),
              );
          }
          await this.persistIngestRecord(ingestRecord);
        } catch (error) {
          this.pendingIngestRecords.push(ingestRecord);
          await this.savePendingIngestRecords();
          throw error;
        }
      }
      let unitOk = true;
      for (const o of result.outcomes) {
        const attemptKey = o.messageKey;
        if (o.outcome === 'rateLimited') {
          all = false;
          unitOk = false;
          rateLimited = true;
        } else if (o.outcome === 'searchRateLimited') {
          all = false;
          unitOk = false;
          searchRateLimited = true;
          this.noteSearchRateLimit(o.resetAtEpochSeconds);
        } else if (o.outcome === 'failed' || o.outcome === 'unjudged') {
          all = false;
          unitOk = false;
          firstTriageFailure ??= {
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
            triageInputTokens: result.triageUsages[0]?.inputTokens ?? 0,
            triageOutputTokens: result.triageUsages[0]?.outputTokens ?? 0,
            dryRun: this.d.dryRun,
          }),
        );
      }
      if ((rateLimited || searchRateLimited) && !this.d.dryRun) break;
      if (unitOk) ack.push(...unit.ackIds);
    }
    const ackIds = ack.filter((id) => id.length > 0);
    if (!this.d.dryRun && ackIds.length > 0)
      await withInboundOperation('Pub/Sub acknowledge', null, () =>
        this.d.pushSubscription.acknowledge(
          source === 'gmail'
            ? this.d.config.gmail.subscriptionName
            : this.d.config.chat.subscriptionPullName,
          ackIds,
        ),
      );
    if (all && !this.d.dryRun) {
      const n = this.d.clock.nowIso();
      this.namedState.update((current) =>
        source === 'gmail'
          ? {
              gmailHistoryId: advanceHistoryId(current.gmailHistoryId, cursor),
              gmailLastSuccessAtIso: n,
              ...(listed ? { gmailMessagesListedAtIso: n } : {}),
              ...(sweep ? { lastSweepAtIso: n } : {}),
            }
          : {
              chatLastSuccessAtIso: n,
            },
      );
      this.lastErrors[source] = null;
    }
    if (rateLimited) {
      if (!this.d.dryRun) {
        await this.reportRateLimit();
      }
      this.d.logWriter.write('dryRun inbound message rate limit exceeded');
    }
    if (firstTriageFailure !== null && !this.d.dryRun)
      throw new Error(
        `triage failed for message ${firstTriageFailure.messageKey}: ${redactInboundReason(firstTriageFailure.reason)}`,
      );
  }
  private persistIngestRecord(input: {
    outcomes: InboundMessageOutcome[];
    messages: InboundMessage[];
    nowIso: string;
  }): Promise<void> {
    return withInboundOperation('Ingest record persistence', null, () =>
      this.d.recordIngestResult(input),
    );
  }
  private async applyGmailResultLabels(input: {
    outcomes: InboundMessageOutcome[];
    messages: InboundMessage[];
  }): Promise<void> {
    for (const outcome of input.outcomes) {
      const message = input.messages.find(
        (candidate) =>
          `${candidate.channel}:${candidate.messageId}` === outcome.messageKey,
      );
      if (message?.channel !== 'gmail') continue;
      if (
        outcome.outcome === 'rateLimited' ||
        outcome.outcome === 'searchRateLimited' ||
        outcome.outcome === 'failed' ||
        outcome.outcome === 'unjudged'
      )
        continue;
      const name = labelNameForOutcome(
        outcome.outcome,
        this.d.config.gmail.receivedLabelNames,
      );
      if (name === null || this.d.dryRun) continue;
      const labelIds = await withInboundOperation(
        'Gmail label ensure',
        message.messageId,
        () => this.d.gmailApi.ensureLabelIds([name]),
      );
      if (labelIds[name])
        await withInboundOperation(
          'Gmail label modify',
          message.messageId,
          () => this.d.gmailApi.addLabel(message.messageId, labelIds[name]),
        );
    }
  }
  private async savePendingIngestRecords(): Promise<void> {
    await withInboundOperation('Ingest record persistence', null, () =>
      this.d.pendingIngestRecordRepository.save([...this.pendingIngestRecords]),
    );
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
  handleGmailDeliveries(d: InboundPushDelivery[]) {
    return this.process(d, 'gmail');
  }
  handleChatDeliveries(d: InboundPushDelivery[]) {
    return this.process(d, 'chat');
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
    const stalledSources = (['gmail', 'chat'] as const).filter((source) =>
      isSourceStalled({
        lastSuccessAtIso:
          (source === 'gmail'
            ? s.gmailLastSuccessAtIso
            : s.chatLastSuccessAtIso) ?? s.serviceStartedAtIso,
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
            lastError: this.lastErrors[source],
          })),
        ),
      });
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
type Unit = {
  ackIds: string[];
  publishTimeIso: string;
  messages: InboundMessage[];
};
type GmailCycle = {
  units: Unit[];
  cursor: string | null;
  listed: boolean;
  baseline: string | null;
};
const emptyGmailCycle = (
  cursor: string | null,
  listed: boolean,
): GmailCycle => ({ units: [], cursor, listed, baseline: null });
const historyAtOrBefore = (historyId: string, baseline: string): boolean => {
  try {
    return BigInt(historyId) <= BigInt(baseline);
  } catch {
    return historyId <= baseline;
  }
};
