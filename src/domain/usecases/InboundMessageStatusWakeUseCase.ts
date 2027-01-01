import { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { Project } from '../entities/Project';
import { AWAITING_WORKSPACE_STATUS_NAME } from '../entities/WorkflowStatus';
import {
  humanCounterpartyVerdictOf,
  InboundStatusWakeSkipReason,
  inboundStatusWakeDecisionOf,
  PersonToUsJudgement,
} from '../services/inboundMessage/inboundStatusWakeTrigger';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { AgentCommentWakeLogRepository } from './adapter-interfaces/AgentCommentWakeLogRepository';
import {
  InboundStatusWakePendingRecord,
  InboundStatusWakePendingRepository,
} from './adapter-interfaces/InboundStatusWakePendingRepository';
import { agentCommentWakeTargetStatusNamesOf } from './IssueAgentCommentWakeUseCase';
import { messageWakeCommentKeyOf } from './agentCommentWakeRateLimit';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';

export type InboundMessageStatusWakeResult =
  | { kind: 'woken' }
  | {
      kind: 'skipped';
      reason: InboundStatusWakeSkipReason | 'issueNotFound' | 'alreadyWoken';
    }
  | { kind: 'pending'; notBeforeMs?: number }
  | { kind: 'unanswered' };

type PendingMove = {
  issueUrl: string;
  message: InboundMessage;
  personToUs: PersonToUsJudgement;
  commentedAt: Date;
  askCount: number;
  notBeforeMs: number | null;
};

const MINUTE_MILLISECONDS = 60 * 1000;

export const UNANSWERED_EXPIRY_MILLISECONDS = 24 * 60 * MINUTE_MILLISECONDS;

export const unansweredAskDelayMilliseconds = (askCount: number): number =>
  Math.min(60, 2 ** askCount) * MINUTE_MILLISECONDS;

const pendingKeyOf = (issueUrl: string, messageId: string): string =>
  `${issueUrl}\n${messageId}`;

const recordKeyOf = (record: InboundStatusWakePendingRecord): string =>
  pendingKeyOf(record.issueUrl, record.message.messageId);

export class InboundMessageStatusWakeUseCase {
  private readonly pendingMoves = new Map<string, PendingMove>();

  constructor(
    readonly dependencies: {
      issueRepository: Pick<
        IssueRepository,
        | 'getIssueByUrl'
        | 'updateStatus'
        | 'clearProjectField'
        | 'removeIssueFromProjectCache'
      >;
      projectOf: () => Promise<Project>;
      ownerSenderIds: readonly string[];
      ownMailboxDomains: readonly string[];
      wakeLog?: AgentCommentWakeLogRepository;
      nowMs?: () => number;
      pendingRepository?: InboundStatusWakePendingRepository;
      askWrittenByPerson?: (
        message: InboundMessage,
      ) => Promise<PersonToUsJudgement>;
    },
  ) {}

  private now = (): number => (this.dependencies.nowMs ?? Date.now)();

  run = async (params: {
    issueUrl: string;
    message: InboundMessage;
    personToUs: PersonToUsJudgement;
    commentedAt: Date;
  }): Promise<InboundMessageStatusWakeResult> => {
    const result = await this.attempt(params);
    const key = pendingKeyOf(params.issueUrl, params.message.messageId);
    if (result.kind === 'unanswered') {
      this.pendingMoves.set(key, {
        ...params,
        askCount: 0,
        notBeforeMs: this.now() + unansweredAskDelayMilliseconds(0),
      });
      await this.persistPending([]);
      return result;
    }
    if (result.kind === 'pending') {
      this.pendingMoves.set(key, {
        ...params,
        askCount: 0,
        notBeforeMs: result.notBeforeMs ?? null,
      });
      await this.persistPending([]);
      return result;
    }
    if (result.kind === 'woken' || result.reason !== 'notHumanCounterparty') {
      this.pendingMoves.delete(key);
      await this.persistPending([key]);
    }
    return result;
  };

  retryPending = async (): Promise<void> => {
    await this.loadPending();
    const resolved: string[] = [];
    const now = this.now();
    for (const pending of [...this.pendingMoves.values()]) {
      const key = pendingKeyOf(pending.issueUrl, pending.message.messageId);
      let current = pending;
      if (
        current.personToUs === null &&
        current.message.origin !== 'calendarDecline'
      ) {
        if (
          now - current.commentedAt.getTime() >=
          UNANSWERED_EXPIRY_MILLISECONDS
        ) {
          console.error(
            `InboundMessageStatusWakeUseCase: no model answer on whether message ${current.message.messageId} on ${current.issueUrl} was written by a person for 24 hours; it is dropped and ${current.issueUrl} is not moved to ${AWAITING_WORKSPACE_STATUS_NAME}`,
          );
          this.pendingMoves.delete(key);
          resolved.push(key);
          continue;
        }
        if (current.notBeforeMs !== null && now < current.notBeforeMs) continue;
        const answer = await this.askSafely(current.message);
        if (answer === null) {
          const askCount = current.askCount + 1;
          this.pendingMoves.set(key, {
            ...current,
            askCount,
            notBeforeMs: now + unansweredAskDelayMilliseconds(askCount),
          });
          continue;
        }
        current = { ...current, personToUs: answer, notBeforeMs: null };
        this.pendingMoves.set(key, current);
      } else if (current.notBeforeMs !== null && now < current.notBeforeMs) {
        continue;
      }
      const result = await this.attempt(current);
      if (result.kind === 'pending' || result.kind === 'unanswered') {
        this.pendingMoves.set(key, {
          ...current,
          notBeforeMs:
            result.kind === 'pending' ? (result.notBeforeMs ?? null) : null,
        });
      } else {
        this.pendingMoves.delete(key);
        resolved.push(key);
      }
    }
    await this.persistPending(resolved);
  };

  private askSafely = async (
    message: InboundMessage,
  ): Promise<PersonToUsJudgement> => {
    const ask = this.dependencies.askWrittenByPerson;
    if (ask === undefined) return null;
    try {
      return await ask(message);
    } catch (error) {
      console.error(
        `InboundMessageStatusWakeUseCase: asking again whether message ${message.messageId} was written by a person failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  };

  private loadPending = async (): Promise<void> => {
    const repository = this.dependencies.pendingRepository;
    if (repository === undefined) return;
    for (const record of await repository.load()) {
      const key = recordKeyOf(record);
      if (this.pendingMoves.has(key)) continue;
      this.pendingMoves.set(key, {
        issueUrl: record.issueUrl,
        message: record.message,
        personToUs: record.personToUs,
        commentedAt: new Date(record.commentedAtIso),
        askCount: record.askCount,
        notBeforeMs:
          record.notBeforeIso === null
            ? null
            : new Date(record.notBeforeIso).getTime(),
      });
    }
  };

  private persistPending = async (
    resolvedKeys: readonly string[],
  ): Promise<void> => {
    const repository = this.dependencies.pendingRepository;
    if (repository === undefined) return;
    const owned = [...this.pendingMoves.entries()];
    const ownedKeys = new Set(owned.map(([key]) => key));
    try {
      await repository.update((stored) => [
        ...stored.filter((record) => {
          const key = recordKeyOf(record);
          return !ownedKeys.has(key) && !resolvedKeys.includes(key);
        }),
        ...owned.map(([, pending]) => ({
          issueUrl: pending.issueUrl,
          message: pending.message,
          personToUs: pending.personToUs,
          commentedAtIso: pending.commentedAt.toISOString(),
          askCount: pending.askCount,
          notBeforeIso:
            pending.notBeforeMs === null
              ? null
              : new Date(pending.notBeforeMs).toISOString(),
        })),
      ]);
    } catch (error) {
      console.error(
        `InboundMessageStatusWakeUseCase: the pending Status moves could not be saved; they are kept in memory only: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  private attempt = async (
    params: Pick<
      PendingMove,
      'issueUrl' | 'message' | 'personToUs' | 'commentedAt'
    >,
  ): Promise<InboundMessageStatusWakeResult> => {
    try {
      return await this.moveIfQualifies(params);
    } catch (error) {
      console.error(
        `InboundMessageStatusWakeUseCase: moving ${params.issueUrl} to ${AWAITING_WORKSPACE_STATUS_NAME} failed; it is retried on the next check: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { kind: 'pending' };
    }
  };

  private moveIfQualifies = async (
    params: Pick<
      PendingMove,
      'issueUrl' | 'message' | 'personToUs' | 'commentedAt'
    >,
  ): Promise<InboundMessageStatusWakeResult> => {
    const { issueRepository, ownerSenderIds, ownMailboxDomains } =
      this.dependencies;
    if (
      params.personToUs === null &&
      params.message.origin !== 'calendarDecline'
    ) {
      const verdict = humanCounterpartyVerdictOf({
        message: params.message,
        ownerSenderIds,
        ownMailboxDomains,
        personToUs: null,
      });
      if (verdict.kind === 'notHuman')
        return { kind: 'skipped', reason: 'notHumanCounterparty' };
      return { kind: 'unanswered' };
    }
    const project = await this.dependencies.projectOf();
    const issue = await issueRepository.getIssueByUrl(params.issueUrl, {
      bypassCache: true,
    });
    if (issue === null) return { kind: 'skipped', reason: 'issueNotFound' };
    const decision = inboundStatusWakeDecisionOf({
      issue,
      targetStatusNames: agentCommentWakeTargetStatusNamesOf(project),
      message: params.message,
      ownerSenderIds,
      ownMailboxDomains,
      personToUs: params.personToUs,
      commentedAt: params.commentedAt,
    });
    const wakeLog = this.dependencies.wakeLog;
    const wakeClaimKey = {
      issueUrl: issue.url,
      commentKey: messageWakeCommentKeyOf(params.message.messageId),
    };
    if (decision.kind === 'skip') {
      if (decision.reason === 'statusEnteredAfterComment' && wakeLog) {
        const claim = await wakeLog.claimWake({
          ...wakeClaimKey,
          atMs: this.now(),
        });
        if (claim.kind === 'alreadyClaimed')
          return { kind: 'skipped', reason: 'alreadyWoken' };
        if (claim.kind === 'claimed') await wakeLog.releaseWake(wakeClaimKey);
      }
      return { kind: 'skipped', reason: decision.reason };
    }

    const awaitingWorkspace = project.status.statuses.find(
      (statusOption) => statusOption.name === AWAITING_WORKSPACE_STATUS_NAME,
    );
    if (awaitingWorkspace === undefined)
      throw new Error(
        `status option '${AWAITING_WORKSPACE_STATUS_NAME}' not found in project ${project.url}`,
      );
    let wakeClaimed = false;
    if (wakeLog) {
      const claim = await wakeLog.claimWake({
        ...wakeClaimKey,
        atMs: this.now(),
      });
      if (claim.kind === 'alreadyClaimed')
        return { kind: 'skipped', reason: 'alreadyWoken' };
      if (claim.kind === 'rateLimited')
        return { kind: 'pending', notBeforeMs: claim.retryAtMs };
      wakeClaimed = true;
    }
    try {
      if (issue.nextActionDate !== null && project.nextActionDate !== null)
        await issueRepository.clearProjectField(
          project,
          project.nextActionDate.fieldId,
          issue,
        );
      if (issue.nextActionHour !== null && project.nextActionHour !== null)
        await issueRepository.clearProjectField(
          project,
          project.nextActionHour.fieldId,
          issue,
        );
      await issueRepository.updateStatus(project, issue, awaitingWorkspace.id);
    } catch (error) {
      if (wakeLog && wakeClaimed) await wakeLog.releaseWake(wakeClaimKey);
      if (error instanceof StaleProjectItemError)
        return { kind: 'skipped', reason: 'statusNotTarget' };
      throw error;
    }
    return { kind: 'woken' };
  };
}
