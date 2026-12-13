import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { isSkippedInboundMessage } from '../services/inboundMessage/inboundMessageSkip';
import { parseGmailPushNotification } from '../services/inboundMessage/inboundGmailPush';
import { gmailMessageToInboundMessage } from '../services/inboundMessage/inboundGmailMessage';
import { chatMessageEventToInboundMessage } from '../services/inboundMessage/inboundChatEvent';
import { labelNameForOutcome } from '../services/inboundMessage/inboundOutcomeLabel';
import { needsRenewal } from '../services/inboundMessage/inboundRenewal';
import {
  isSourceStalled,
  stallIssueTitle,
  shouldOpenStallIssue,
} from '../services/inboundMessage/inboundStallDetection';
import { inboundServeLogLine } from '../services/inboundMessage/inboundServeLogLine';
import type {
  ProcessInboundMessagesResult,
  ProcessInboundMessagesUseCase,
} from './ProcessInboundMessagesUseCase';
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
    },
  ) {}
  private async process(
    deliveries: InboundPushDelivery[],
    source: 'gmail' | 'chat',
    sweep: { ids: string[]; cursor: string | null } | null = null,
  ): Promise<void> {
    const s = this.d.stateRepository.load();
    let sweepIds: string[] | null = sweep?.ids ?? null;
    let sweepCursor: string | null = sweep?.cursor ?? null;
    if (
      source === 'gmail' &&
      deliveries.length === 0 &&
      sweep === null &&
      s.gmailHistoryId
    ) {
      const h = await this.d.gmailApi.listHistoryMessageIds(s.gmailHistoryId);
      sweepIds =
        h.kind === 'historyExpired'
          ? await this.d.gmailApi.listMessageIdsSince(
              s.gmailLastSuccessAtIso ?? s.serviceStartedAtIso,
            )
          : h.messageIds;
      sweepCursor = h.kind === 'ok' ? h.historyId : null;
    }
    let all = true;
    let cursor: string | null = null;
    const ack: string[] = [];
    const work: Array<
      InboundPushDelivery & { ids: string[] | null; cursor: string | null }
    > =
      deliveries.length === 0 && sweepIds !== null
        ? [
            {
              ackId: '',
              publishTimeIso: this.d.clock.nowIso(),
              attributes: {},
              dataBase64: '',
              ids: sweepIds,
              cursor: sweepCursor,
            },
          ]
        : deliveries.map((delivery) => ({
            ...delivery,
            ids: null,
            cursor: null,
          }));
    for (const d of work) {
      let msgs: InboundMessage[] = [];
      if (source === 'gmail') {
        let ids: string[];
        if (d.ids !== null) {
          ids = d.ids;
        } else {
          const p = parseGmailPushNotification(d.dataBase64);
          const h: Awaited<
            ReturnType<InboundGmailApi['listHistoryMessageIds']>
          > = s.gmailHistoryId
            ? await this.d.gmailApi.listHistoryMessageIds(s.gmailHistoryId)
            : { kind: 'ok', historyId: p.historyId, messageIds: [] };
          ids =
            h.kind === 'historyExpired'
              ? await this.d.gmailApi.listMessageIdsSince(
                  s.gmailLastSuccessAtIso ?? s.serviceStartedAtIso,
                )
              : h.messageIds;
          cursor = h.kind === 'ok' ? h.historyId : p.historyId;
        }
        for (const id of ids) {
          const raw = await this.d.gmailApi.getMessage(id);
          msgs.push(gmailMessageToInboundMessage(raw));
        }
        if (d.ids !== null) cursor = d.cursor;
      } else {
        const data: unknown = JSON.parse(
          Buffer.from(d.dataBase64, 'base64').toString('utf8'),
        );
        const m = chatMessageEventToInboundMessage(
          { ceType: d.attributes['ce-type'] ?? '', data },
          this.d.config.chat.mailboxUserName,
        );
        if (m) msgs = [m];
      }
      if (!msgs.length) {
        ack.push(d.ackId);
        continue;
      }
      const processable = msgs.filter(
        (m) => !isSkippedInboundMessage(m, this.d.project.skipLabelIds),
      );
      if (processable.length === 0) {
        if (this.d.dryRun)
          this.d.logWriter.write('dryRun skipped inbound message');
        ack.push(d.ackId);
        continue;
      }
      const result = await this.d.processMessages.execute({
        project: this.d.project,
        triageModel: this.d.triageModel,
        criteriaText: this.d.criteriaText,
        messages: processable,
      });
      for (const o of result.outcomes) {
        if (o.outcome === 'failed' || o.outcome === 'unjudged') all = false;
        const msg = msgs.find(
          (x) => `${x.channel}:${x.messageId}` === o.messageKey,
        );
        if (msg) {
          const name =
            source === 'gmail'
              ? labelNameForOutcome(
                  o.outcome,
                  this.d.config.gmail.receivedLabelNames,
                )
              : null;
          if (name && !this.d.dryRun) {
            const ids = await this.d.gmailApi.ensureLabelIds([name]);
            if (ids[name])
              await this.d.gmailApi.addLabel(msg.messageId, ids[name]);
          }
          this.d.logWriter.write(
            inboundServeLogLine({
              source,
              messageId: msg.messageId,
              receivedAtIso: msg.sentAtIso,
              publishTimeIso: d.publishTimeIso,
              processedAtIso: this.d.clock.nowIso(),
              outcome: o.outcome,
              triageInputTokens: result.triageUsages[0]?.inputTokens ?? 0,
              triageOutputTokens: result.triageUsages[0]?.outputTokens ?? 0,
              dryRun: this.d.dryRun,
            }),
          );
        }
      }
      if (all) ack.push(d.ackId);
    }
    if (!this.d.dryRun && ack.length)
      await this.d.pushSubscription.acknowledge(
        source === 'gmail'
          ? this.d.config.gmail.subscriptionName
          : this.d.config.chat.subscriptionPullName,
        ack,
      );
    if (all && !this.d.dryRun && (deliveries.length > 0 || sweepIds !== null)) {
      const n = this.d.clock.nowIso();
      this.d.stateRepository.save({
        ...s,
        ...(source === 'gmail'
          ? {
              gmailHistoryId: cursor === null ? s.gmailHistoryId : cursor,
              gmailLastSuccessAtIso: n,
              ...(sweep !== null ? { lastSweepAtIso: n } : {}),
            }
          : { chatLastSuccessAtIso: n }),
      });
    }
    if (!all) {
      const failed = this.d.dryRun
        ? 'inbound message processing failed'
        : 'triage failed';
      throw new Error(failed);
    }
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
        marginMinutes: 1440,
      })
    )
      return;
    if (this.d.dryRun) {
      this.d.logWriter.write('would renew Gmail watch');
      return;
    }
    const r = await this.d.gmailApi.renewWatch(this.d.config.gmail.topicName);
    this.d.stateRepository.save({
      ...s,
      gmailWatchExpiresAtIso: r.expiresAtIso,
    });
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
      });
    this.d.stateRepository.save({
      ...s,
      chatSubscriptionName: r.name,
      chatSubscriptionExpiresAtIso: r.expireTimeIso,
    });
  }
  async sweepGmail() {
    const s = this.d.stateRepository.load(),
      ids: Awaited<ReturnType<InboundGmailApi['listHistoryMessageIds']>> =
        s.gmailHistoryId
          ? await this.d.gmailApi.listHistoryMessageIds(s.gmailHistoryId)
          : { kind: 'historyExpired' };
    const messageIds =
      ids.kind === 'ok'
        ? ids.messageIds
        : await this.d.gmailApi.listMessageIdsSince(
            s.gmailLastSuccessAtIso ?? s.serviceStartedAtIso,
          );
    await this.process([], 'gmail', {
      ids: messageIds,
      cursor: ids.kind === 'ok' ? ids.historyId : null,
    });
  }
  async checkStalls() {
    if (this.d.dryRun) {
      this.d.logWriter.write('would create stall issue');
      return;
    }
    const s = this.d.stateRepository.load();
    const sources: Array<'gmail' | 'chat'> = ['gmail', 'chat'];
    for (const source of sources) {
      const last =
        source === 'gmail' ? s.gmailLastSuccessAtIso : s.chatLastSuccessAtIso;
      const stalled = isSourceStalled({
        lastSuccessAtIso: last ?? s.serviceStartedAtIso,
        nowIso: this.d.clock.nowIso(),
        thresholdMinutes: this.d.config.stallThresholdMinutes,
      });
      const open = await this.d.stallIssueRepository.findOpenStallIssueUrl(
        this.d.project.taskRepository,
        stallIssueTitle(source),
      );
      if (shouldOpenStallIssue({ stalled, openStallIssueUrl: open }))
        await this.d.stallIssueRepository.createStallIssue({
          taskRepository: this.d.project.taskRepository,
          title: stallIssueTitle(source),
          body: 'Inbound message processing has not completed successfully.',
        });
    }
  }
}
