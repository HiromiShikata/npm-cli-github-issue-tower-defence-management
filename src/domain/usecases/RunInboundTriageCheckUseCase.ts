import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTriageRecord } from '../entities/inboundMessage/InboundTriageRecord';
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
    let state = await this.dependencies.opusCheckStateRepository.read();
    if (state === null) {
      state = initialOpusCheckState(input.nowIso);
      if (!input.dryRun)
        await this.dependencies.opusCheckStateRepository.write(state);
    }
    if (state.stable) return { kind: 'stable' };
    if (!isOpusCheckDue(state, input.nowIso))
      return { kind: 'notDue', nextDueAtIso: state.nextDueAtIso };
    const records = (
      await this.dependencies.triageLogRepository.readAll()
    ).filter(
      (record) =>
        Date.parse(record.recordedAtIso) >
          Date.parse(state?.lastCheckedAtIso ?? state.startedAtIso) &&
        Date.parse(record.recordedAtIso) <= Date.parse(input.nowIso),
    );
    const orderedRecords = [...records].sort(
      (left, right) =>
        Date.parse(left.recordedAtIso) - Date.parse(right.recordedAtIso),
    );
    let sentRecords: InboundTriageRecord[] = [];
    let errors: InboundOpusError[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    try {
      const batches = packInboundOpusCheckBatches({
        rulesText: input.rulesText,
        criteriaText: input.criteriaText,
        records: orderedRecords,
      });
      const batch = batches[0];
      if (batch !== undefined) {
        sentRecords = batch;
        const firstLeftoverRecord = orderedRecords[batch.length];
        if (firstLeftoverRecord !== undefined) {
          const leftoverTs = firstLeftoverRecord.recordedAtIso;
          while (
            sentRecords.length > 0 &&
            sentRecords[sentRecords.length - 1]?.recordedAtIso === leftoverTs
          ) {
            sentRecords.pop();
          }
          if (sentRecords.length === 0) {
            throw new Error(
              'A recordedAt group does not fit in one prompt; recordedAt cannot be split',
            );
          }
        }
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
        errors = [
          ...errors,
          ...parseInboundOpusCheckOutput(
            run.rawText,
            new Set(sentRecords.map((record) => record.message.messageId)),
          ),
        ];
      } else if (orderedRecords.length === 0) {
        const run = await this.dependencies.triageRepository.runTriage({
          model: input.opusModel,
          prompt: buildInboundOpusCheckPrompt({
            rulesText: input.rulesText,
            criteriaText: input.criteriaText,
            records: [],
          }),
        });
        inputTokens += run.inputTokens;
        outputTokens += run.outputTokens;
        errors = parseInboundOpusCheckOutput(run.rawText, new Set());
      }
    } catch (error) {
      const next = opusCheckStateAfter({
        state,
        checkedAtIso: input.nowIso,
        outcome: { kind: 'failed', reason: reasonOf(error) },
        usage: { inputTokens, outputTokens },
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
    const failedFollowUps: { messageId: string; reason: string }[] = [];
    let ruleFixTaskTitle: string | null = null;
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
      }
    }
    if (errors.length > 0) {
      ruleFixTaskTitle = inboundRuleFixTaskTitleOf(input.nowIso);
      try {
        if (!input.dryRun)
          await this.dependencies.taskRepository.createTask({
            taskRepository: input.project.taskRepository,
            title: ruleFixTaskTitle,
            body: inboundRuleFixTaskBodyOf({ errors, recordsByMessageId }),
            labelNames: input.project.newTaskLabelNames,
          });
      } catch (failure) {
        failedFollowUps.push({ messageId: '', reason: reasonOf(failure) });
      }
    }
    const leftoverRecordCount = orderedRecords.length - sentRecords.length;
    let next = opusCheckStateAfter({
      state,
      checkedAtIso: input.nowIso,
      outcome:
        errors.length === 0
          ? { kind: 'zeroErrors' }
          : { kind: 'errors', errorCount: errors.length },
      usage: { inputTokens, outputTokens },
    });
    if (leftoverRecordCount > 0) {
      next = {
        ...next,
        checksCompleted:
          errors.length === 0 ? state.checksCompleted : next.checksCompleted,
        stable: errors.length === 0 ? state.stable : false,
        lastCheckedAtIso:
          sentRecords[sentRecords.length - 1]?.recordedAtIso ??
          state.lastCheckedAtIso,
        nextDueAtIso: new Date(
          Date.parse(input.nowIso) + 3600000,
        ).toISOString(),
      };
    }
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
