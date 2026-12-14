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
import {
  advanceHistoryId,
  startHistoryIdBefore,
} from '../services/inboundMessage/inboundHistoryId';
import {
  isSourceStalled,
  stallIssueBody,
  stallIssueTitle,
  shouldOpenStallIssue,
} from '../services/inboundMessage/inboundStallDetection';
import { inboundServeLogLine } from '../services/inboundMessage/inboundServeLogLine';
import type {
  ProcessInboundMessagesResult,
  ProcessInboundMessagesUseCase,
} from './ProcessInboundMessagesUseCase';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundGmailApi } from './adapter-interfaces/InboundGmailApi';
import type { InboundChatSubscriptionApi } from './adapter-interfaces/InboundChatSubscriptionApi';
import type { InboundServeStateRepository } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundStallIssueRepository } from './adapter-interfaces/InboundStallIssueRepository';
import type { InboundLogWriter } from './adapter-interfaces/InboundLogWriter';
import type { Clock } from './adapter-interfaces/Clock';
export class ServeInboundMessagesUseCase {
  constructor(
    private readonly d: {
      processMessages: {
        execute: (
          input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
        ) => Promise<ProcessInboundMessagesResult>;
      };
      project: InboundIngestProjectConfig;
      triageModel: string;
      criteriaText: string;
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
      triageAvailability?: () => boolean;
    },
  ) {}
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
      notification: parseGmailPushNotification(delivery.dataBase64),
    }));
    if (this.d.dryRun)
      for (const n of notifications)
        this.d.logWriter.write(
          `dryRun Gmail notification historyId=${n.notification.historyId} publishTime=${n.delivery.publishTimeIso}`,
        );
    let start = s.gmailHistoryId;
    if (start === null) {
      if (notifications.length > 0) {
        start = startHistoryIdBefore(
          notifications.map((n) => n.notification.historyId),
        );
        this.d.logWriter.write(
          `Gmail history baseline from pending notifications: ${start}`,
        );
      } else {
        if (sweep) return emptyGmailCycle(null, false);
        const baseline = await this.d.gmailApi.currentHistoryId();
        this.d.logWriter.write(`Gmail history baseline: ${baseline}`);
        return emptyGmailCycle(baseline, true);
      }
    }
    if (notifications.length === 0 && !sweep)
      return emptyGmailCycle(null, false);
    const h = await this.d.gmailApi.listHistoryMessageIds(start);
    let ids: string[];
    let cursor: string;
    if (h.kind === 'historyExpired') {
      cursor = await this.d.gmailApi.currentHistoryId();
      ids = await this.d.gmailApi.listMessageIdsSince(
        s.gmailMessagesListedAtIso ?? s.serviceStartedAtIso,
      );
    } else {
      ids = h.messageIds;
      cursor = h.historyId;
    }
    if (this.d.dryRun)
      this.d.logWriter.write(
        `dryRun Gmail history from ${start} lists ${ids.length} message(s)`,
      );
    const messages: InboundMessage[] = [];
    for (const id of ids) {
      const raw = await this.d.gmailApi.getMessage(id);
      if (raw !== null) messages.push(gmailMessageToInboundMessage(raw));
    }
    return {
      units: [
        {
          ackIds: deliveries.map((delivery) => delivery.ackId),
          publishTimeIso:
            deliveries[0]?.publishTimeIso ?? this.d.clock.nowIso(),
          messages,
        },
      ],
      cursor,
      listed: true,
    };
  }
  private chatCycle(deliveries: InboundPushDelivery[]): Unit[] {
    return deliveries.map((delivery) => {
      const data: unknown = JSON.parse(
        Buffer.from(delivery.dataBase64, 'base64').toString('utf8'),
      );
      const m = chatMessageEventToInboundMessage(
        { ceType: delivery.attributes['ce-type'] ?? '', data },
        this.d.config.chat.mailboxUserName,
      );
      return {
        ackIds: [delivery.ackId],
        publishTimeIso: delivery.publishTimeIso,
        messages: m ? [m] : [],
      };
    });
  }
  private readonly locks: Record<'gmail' | 'chat', Promise<unknown>> = {
    gmail: Promise.resolve(),
    chat: Promise.resolve(),
  };
  private readonly failedAttempts = new Map<string, number>();
  private process(
    deliveries: InboundPushDelivery[],
    source: 'gmail' | 'chat',
    sweep = false,
  ): Promise<void> {
    const next = this.locks[source].then(() =>
      this.processExclusive(deliveries, source, sweep),
    );
    this.locks[source] = next.catch(() => undefined);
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
    const s = this.d.stateRepository.load();
    let units: Unit[];
    let cursor: string | null = null;
    let listed = false;
    if (source === 'gmail') {
      const cycle = await this.gmailCycle(s, deliveries, sweep);
      units = cycle.units;
      cursor = cycle.cursor;
      listed = cycle.listed;
    } else {
      units = this.chatCycle(deliveries);
    }
    let all = true;
    const ack: string[] = [];
    const gaveUp: string[] = [];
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
      const result = await this.d.processMessages.execute({
        project: this.d.project,
        triageModel: this.d.triageModel,
        criteriaText: this.d.criteriaText,
        messages: processable,
      });
      let unitOk = true;
      for (const o of result.outcomes) {
        const attemptKey = o.messageKey;
        if (o.outcome === 'failed' || o.outcome === 'unjudged') {
          const attempts = (this.failedAttempts.get(attemptKey) ?? 0) + 1;
          if (attempts >= MAX_FAILED_ATTEMPTS) {
            this.failedAttempts.delete(attemptKey);
            gaveUp.push(attemptKey);
          } else {
            this.failedAttempts.set(attemptKey, attempts);
            all = false;
            unitOk = false;
          }
        } else {
          this.failedAttempts.delete(attemptKey);
        }
        const msg = unit.messages.find(
          (x) => `${x.channel}:${x.messageId}` === o.messageKey,
        );
        if (!msg) continue;
        const name =
          source === 'gmail'
            ? labelNameForOutcome(
                o.outcome,
                this.d.config.gmail.receivedLabelNames,
              )
            : null;
        if (name && !this.d.dryRun) {
          const labelIds = await this.d.gmailApi.ensureLabelIds([name]);
          if (labelIds[name])
            await this.d.gmailApi.addLabel(msg.messageId, labelIds[name]);
        }
        this.d.logWriter.write(
          inboundServeLogLine({
            source,
            messageId: msg.messageId,
            receivedAtIso: msg.sentAtIso,
            publishTimeIso: unit.publishTimeIso,
            processedAtIso: this.d.clock.nowIso(),
            outcome: o.outcome,
            triageInputTokens: result.triageUsages[0]?.inputTokens ?? 0,
            triageOutputTokens: result.triageUsages[0]?.outputTokens ?? 0,
            dryRun: this.d.dryRun,
          }),
        );
      }
      if (unitOk) ack.push(...unit.ackIds);
    }
    if (gaveUp.length > 0 && !this.d.dryRun) await this.reportGivenUp(gaveUp);
    const ackIds = ack.filter((id) => id.length > 0);
    if (!this.d.dryRun && ackIds.length > 0)
      await this.d.pushSubscription.acknowledge(
        source === 'gmail'
          ? this.d.config.gmail.subscriptionName
          : this.d.config.chat.subscriptionPullName,
        ackIds,
      );
    if (all && !this.d.dryRun) {
      const n = this.d.clock.nowIso();
      this.d.stateRepository.update((current) =>
        source === 'gmail'
          ? {
              gmailHistoryId: advanceHistoryId(current.gmailHistoryId, cursor),
              gmailLastSuccessAtIso: n,
              ...(listed ? { gmailMessagesListedAtIso: n } : {}),
              ...(sweep ? { lastSweepAtIso: n } : {}),
            }
          : { chatLastSuccessAtIso: n },
      );
      this.lastErrors[source] = null;
    }
    if (!all && !this.d.dryRun) throw new Error('triage failed');
  }
  private async reportGivenUp(messageKeys: string[]): Promise<void> {
    const title = 'inbound-message ingest gave up on messages';
    const open = await this.d.stallIssueRepository.findOpenStallIssueUrl(
      this.d.project.taskRepository,
      title,
    );
    if (open === null)
      await this.d.stallIssueRepository.createStallIssue({
        taskRepository: this.d.project.taskRepository,
        title,
        body: [
          `Triage did not reach a terminal outcome after ${MAX_FAILED_ATTEMPTS} attempts, so these messages were acknowledged without a task or comment:`,
          ...messageKeys.map((key) => `- ${key}`),
        ].join('\n'),
      });
  }
  handleGmailDeliveries(d: InboundPushDelivery[]) {
    return this.process(d, 'gmail');
  }
  handleChatDeliveries(d: InboundPushDelivery[]) {
    return this.process(d, 'chat');
  }
  async renewGmailWatchIfNeeded() {
    const s = this.d.stateRepository.load(),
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
    this.d.stateRepository.update(() => ({
      gmailWatchExpiresAtIso: r.expiresAtIso,
    }));
  }
  async ensureChatSubscription() {
    if (this.d.dryRun) {
      this.d.logWriter.write('would renew Chat subscription');
      return;
    }
    const s = this.d.stateRepository.load(),
      r = await this.d.chatSubscriptionApi.ensureSubscription({
        existingName: s.chatSubscriptionName,
        expiresAtIso: s.chatSubscriptionExpiresAtIso,
        nowIso: this.d.clock.nowIso(),
        marginMinutes: this.d.config.renewalMarginMinutes,
        targetResource: this.d.config.chat.targetResource,
        eventType: this.d.config.chat.eventType,
        notificationTopicName: this.d.config.chat.notificationTopicName,
      });
    this.d.stateRepository.update(() => ({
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
    const s = this.d.stateRepository.load();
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
    const open = await this.d.stallIssueRepository.findOpenStallIssueUrl(
      this.d.project.taskRepository,
      stallIssueTitle(),
    );
    if (shouldOpenStallIssue({ stalled: true, openStallIssueUrl: open }))
      await this.d.stallIssueRepository.createStallIssue({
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
const MAX_FAILED_ATTEMPTS = 5;
type Unit = {
  ackIds: string[];
  publishTimeIso: string;
  messages: InboundMessage[];
};
type GmailCycle = { units: Unit[]; cursor: string | null; listed: boolean };
const emptyGmailCycle = (
  cursor: string | null,
  listed: boolean,
): GmailCycle => ({ units: [], cursor, listed });
