import { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { Project } from '../entities/Project';
import { AWAITING_WORKSPACE_STATUS_NAME } from '../entities/WorkflowStatus';
import {
  InboundStatusWakeSkipReason,
  inboundStatusWakeDecisionOf,
  PersonToUsJudgement,
} from '../services/inboundMessage/inboundStatusWakeTrigger';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { AgentCommentWakeLogRepository } from './adapter-interfaces/AgentCommentWakeLogRepository';
import { InboundStatusWakePendingRepository } from './adapter-interfaces/InboundStatusWakePendingRepository';
import { agentCommentWakeTargetStatusNamesOf } from './IssueAgentCommentWakeUseCase';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';

export type InboundMessageStatusWakeResult =
  | { kind: 'woken' }
  | {
      kind: 'skipped';
      reason: InboundStatusWakeSkipReason | 'issueNotFound' | 'alreadyWoken';
    }
  | { kind: 'pending' };

type PendingMove = {
  issueUrl: string;
  message: InboundMessage;
  personToUs: PersonToUsJudgement;
  commentedAt: Date;
};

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
    },
  ) {}

  run = async (params: {
    issueUrl: string;
    message: InboundMessage;
    personToUs: PersonToUsJudgement;
    commentedAt: Date;
  }): Promise<InboundMessageStatusWakeResult> => {
    const result = await this.attempt(params);
    if (result.kind === 'pending')
      this.pendingMoves.set(params.issueUrl, params);
    else if (
      result.kind === 'woken' ||
      result.reason !== 'notHumanCounterparty'
    )
      this.pendingMoves.delete(params.issueUrl);
    await this.persistPending(
      result.kind === 'pending' ? [] : [params.issueUrl],
    );
    return result;
  };

  retryPending = async (): Promise<void> => {
    await this.loadPending();
    const resolved: string[] = [];
    for (const pending of [...this.pendingMoves.values()]) {
      const result = await this.attempt(pending);
      if (result.kind !== 'pending') {
        this.pendingMoves.delete(pending.issueUrl);
        resolved.push(pending.issueUrl);
      }
    }
    await this.persistPending(resolved);
  };

  private loadPending = async (): Promise<void> => {
    const repository = this.dependencies.pendingRepository;
    if (repository === undefined) return;
    for (const record of await repository.load()) {
      if (this.pendingMoves.has(record.issueUrl)) continue;
      this.pendingMoves.set(record.issueUrl, {
        issueUrl: record.issueUrl,
        message: record.message,
        personToUs: record.personToUs,
        commentedAt: new Date(record.commentedAtIso),
      });
    }
  };

  private persistPending = async (
    resolvedIssueUrls: readonly string[],
  ): Promise<void> => {
    const repository = this.dependencies.pendingRepository;
    if (repository === undefined) return;
    const owned = [...this.pendingMoves.values()];
    const ownedIssueUrls = new Set(owned.map((pending) => pending.issueUrl));
    try {
      await repository.update((stored) => [
        ...stored.filter(
          (record) =>
            !ownedIssueUrls.has(record.issueUrl) &&
            !resolvedIssueUrls.includes(record.issueUrl),
        ),
        ...owned.map((pending) => ({
          issueUrl: pending.issueUrl,
          message: pending.message,
          personToUs: pending.personToUs,
          commentedAtIso: pending.commentedAt.toISOString(),
        })),
      ]);
    } catch (error) {
      console.error(
        `InboundMessageStatusWakeUseCase: the pending Status moves could not be saved; they are kept in memory only: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  private attempt = async (
    params: PendingMove,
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
    params: PendingMove,
  ): Promise<InboundMessageStatusWakeResult> => {
    const { issueRepository, ownerSenderIds, ownMailboxDomains } =
      this.dependencies;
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
      commentKey: `message:${params.message.messageId}`,
    };
    if (decision.kind === 'skip') {
      if (decision.reason === 'statusEnteredAfterComment' && wakeLog) {
        const claim = await wakeLog.claimWake({
          ...wakeClaimKey,
          atMs: (this.dependencies.nowMs ?? Date.now)(),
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
        atMs: (this.dependencies.nowMs ?? Date.now)(),
      });
      if (claim.kind === 'alreadyClaimed')
        return { kind: 'skipped', reason: 'alreadyWoken' };
      if (claim.kind === 'rateLimited') return { kind: 'pending' };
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
