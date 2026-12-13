import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTriageRecord } from '../entities/inboundMessage/InboundTriageRecord';
import type { PendingFollowUp } from '../entities/inboundMessage/InboundPendingFollowUp';
import type { OpusCheckState } from '../services/inboundMessage/inboundOpusCheckSchedule';
import type { InboundOpusError } from '../services/inboundMessage/inboundOpusCheck';
import {
  buildInboundOpusCheckPrompt,
  inboundRuleFixTaskBodyOf,
  inboundRuleFixTaskTitleOf,
  packInboundOpusCheckBatches,
  parseInboundOpusCheckOutput,
} from '../services/inboundMessage/inboundOpusCheck';
import {
  initialOpusCheckState,
  isOpusCheckDue,
  opusCheckStateAfter,
} from '../services/inboundMessage/inboundOpusCheckSchedule';
import {
  inboundNewTaskBodyOf,
  inboundNewTaskTitleOf,
  inboundTaskCommentBodyOf,
} from '../services/inboundMessage/inboundTaskComment';
import type { InboundOpusCheckStateRepository } from './adapter-interfaces/InboundOpusCheckStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
export type InboundOpusFollowUp =
  | { messageId: string; kind: 'commentOnTask'; issueUrl: string }
  | { messageId: string; kind: 'createTask' }
  | { messageId: string; kind: 'none' };
export type RunInboundTriageCheckResult =
  | { kind: 'notDue'; nextDueAtIso: string | null }
  | { kind: 'stable' }
  | {
      kind: 'checked';
      checkedAtIso: string;
      recordsChecked: number;
      leftoverRecordCount: number;
      errors: InboundOpusError[];
      followUps: InboundOpusFollowUp[];
      ruleFixTaskTitle: string | null;
      failedFollowUps: { messageId: string; reason: string }[];
      inputTokens: number;
      outputTokens: number;
      nextDueAtIso: string | null;
      dryRun: boolean;
    }
  | { kind: 'failed'; reason: string; nextDueAtIso: string; dryRun: boolean };
const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
export class RunInboundTriageCheckUseCase {
  constructor(
    private readonly dependencies: {
      opusCheckStateRepository: InboundOpusCheckStateRepository;
      triageLogRepository: { readAll(): Promise<InboundTriageRecord[]> };
      triageRepository: InboundTriageRepository;
      taskRepository: InboundTaskRepository;
    },
  ) {}
  async execute(input: {
    nowIso: string;
    opusModel: string;
    rulesText: string;
    criteriaText: string;
    project: InboundIngestProjectConfig;
    dryRun: boolean;
  }): Promise<RunInboundTriageCheckResult> {
    let state =
      (await this.dependencies.opusCheckStateRepository.read()) as OpusCheckState | null;
    if (state === null) {
      state = initialOpusCheckState(input.nowIso);
      if (!input.dryRun)
        await this.dependencies.opusCheckStateRepository.write(state);
    }
    if (state === null)
      throw new Error('inbound Opus state was not initialized');
    if (state.stable) return { kind: 'stable' };
    if (!isOpusCheckDue(state, input.nowIso))
      return { kind: 'notDue', nextDueAtIso: state.nextDueAtIso };
    const existingPendingFollowUps = (state.pendingFollowUps ??
      []) as unknown as PendingFollowUp[];
    state = {
      ...state,
      pendingFollowUps:
        existingPendingFollowUps as OpusCheckState['pendingFollowUps'],
      pendingRuleFixTask: state.pendingRuleFixTask ?? null,
    };
    const failedFollowUps: { messageId: string; reason: string }[] = [];
    const pendingFollowUps: PendingFollowUp[] = [...existingPendingFollowUps];
    let pendingRuleFixTask = state.pendingRuleFixTask ?? null;
    if (pendingRuleFixTask !== null) {
      try {
        if (!input.dryRun)
          await this.dependencies.taskRepository.createTask({
            taskRepository: input.project.taskRepository,
            title: pendingRuleFixTask.title,
            body: pendingRuleFixTask.body,
            labelNames: input.project.newTaskLabelNames,
          });
        pendingRuleFixTask = null;
      } catch (error) {
        failedFollowUps.push({ messageId: '', reason: reasonOf(error) });
      }
    }
    for (const pending of existingPendingFollowUps) {
      try {
        if (pending.correctCategory !== 'ignore' && !input.dryRun) {
          if (pending.correctIssueUrl !== null)
            await this.dependencies.taskRepository.commentOnTask(
              pending.correctIssueUrl,
              inboundTaskCommentBodyOf(pending.message),
            );
          else
            await this.dependencies.taskRepository.createTask({
              taskRepository: input.project.taskRepository,
              title: inboundNewTaskTitleOf(pending.message),
              body: inboundNewTaskBodyOf(pending.message),
              labelNames: input.project.newTaskLabelNames,
            });
        }
        if (!input.dryRun)
          pendingFollowUps.splice(pendingFollowUps.indexOf(pending), 1);
      } catch (error) {
        failedFollowUps.push({
          messageId: pending.message.messageId,
          reason: reasonOf(error),
        });
      }
    }
    const window = (
      await this.dependencies.triageLogRepository.readAll()
    ).slice(state.consumedRecordCount);
    let sentRecords: InboundTriageRecord[] = [];
    let errors: InboundOpusError[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    try {
      const batches = packInboundOpusCheckBatches({
        rulesText: input.rulesText,
        criteriaText: input.criteriaText,
        records: window,
      });
      sentRecords = batches[0] ?? [];
      const run = await this.dependencies.triageRepository.runTriage({
        model: input.opusModel,
        prompt: buildInboundOpusCheckPrompt({
          rulesText: input.rulesText,
          criteriaText: input.criteriaText,
          records: sentRecords,
        }),
      });
      inputTokens += run.inputTokens;
      outputTokens += run.outputTokens;
      errors = parseInboundOpusCheckOutput(
        run.rawText,
        new Set(sentRecords.map((record) => record.message.messageId)),
      );
    } catch (error) {
      const next = opusCheckStateAfter({
        state,
        checkedAtIso: input.nowIso,
        outcome: { kind: 'failed', reason: reasonOf(error) },
        usage: { inputTokens, outputTokens },
        sentRecordCount: 0,
        hasLeftover: false,
      });
      if (!input.dryRun)
        await this.dependencies.opusCheckStateRepository.write(next);
      return {
        kind: 'failed',
        reason: reasonOf(error),
        nextDueAtIso: next.nextDueAtIso ?? input.nowIso,
        dryRun: input.dryRun,
      };
    }
    const recordsByMessageId = new Map(
      sentRecords.map((record) => [record.message.messageId, record]),
    );
    const followUps: InboundOpusFollowUp[] = [];
    let ruleFixTaskTitle: string | null = null;
    let ruleFixTaskBody: string | null = null;
    for (const error of errors) {
      const record = recordsByMessageId.get(error.messageId);
      if (!record) continue;
      if (error.correctCategory === 'ignore') {
        followUps.push({ messageId: error.messageId, kind: 'none' });
        continue;
      }
      try {
        if (error.correctIssueUrl !== null) {
          followUps.push({
            messageId: error.messageId,
            kind: 'commentOnTask',
            issueUrl: error.correctIssueUrl,
          });
          if (!input.dryRun)
            await this.dependencies.taskRepository.commentOnTask(
              error.correctIssueUrl,
              inboundTaskCommentBodyOf(record.message),
            );
        } else {
          followUps.push({ messageId: error.messageId, kind: 'createTask' });
          if (!input.dryRun)
            await this.dependencies.taskRepository.createTask({
              taskRepository: input.project.taskRepository,
              title: inboundNewTaskTitleOf(record.message),
              body: inboundNewTaskBodyOf(record.message),
              labelNames: input.project.newTaskLabelNames,
            });
        }
      } catch (failure) {
        failedFollowUps.push({
          messageId: error.messageId,
          reason: reasonOf(failure),
        });
        pendingFollowUps.push({
          message: record.message,
          correctCategory: error.correctCategory,
          correctIssueUrl: error.correctIssueUrl,
          reason: error.reason,
        });
      }
    }
    if (errors.length > 0) {
      ruleFixTaskTitle = inboundRuleFixTaskTitleOf(input.nowIso);
      ruleFixTaskBody = inboundRuleFixTaskBodyOf({
        errors,
        recordsByMessageId,
      });
      try {
        if (!input.dryRun)
          await this.dependencies.taskRepository.createTask({
            taskRepository: input.project.taskRepository,
            title: ruleFixTaskTitle,
            body: ruleFixTaskBody,
            labelNames: input.project.newTaskLabelNames,
          });
      } catch (failure) {
        failedFollowUps.push({ messageId: '', reason: reasonOf(failure) });
        pendingRuleFixTask = { title: ruleFixTaskTitle, body: ruleFixTaskBody };
      }
    }
    const leftoverRecordCount = window.length - sentRecords.length;
    const next = opusCheckStateAfter({
      state,
      checkedAtIso: input.nowIso,
      outcome:
        errors.length === 0
          ? { kind: 'zeroErrors' }
          : { kind: 'errors', errorCount: errors.length },
      usage: { inputTokens, outputTokens },
      sentRecordCount: sentRecords.length,
      hasLeftover: leftoverRecordCount > 0,
    });
    next.pendingFollowUps =
      pendingFollowUps as OpusCheckState['pendingFollowUps'];
    next.pendingRuleFixTask = pendingRuleFixTask;
    if (!input.dryRun)
      await this.dependencies.opusCheckStateRepository.write(next);
    return {
      kind: 'checked',
      checkedAtIso: input.nowIso,
      recordsChecked: sentRecords.length,
      leftoverRecordCount,
      errors,
      followUps,
      ruleFixTaskTitle,
      failedFollowUps,
      inputTokens,
      outputTokens,
      nextDueAtIso: next.nextDueAtIso,
      dryRun: input.dryRun,
    };
  }
}
