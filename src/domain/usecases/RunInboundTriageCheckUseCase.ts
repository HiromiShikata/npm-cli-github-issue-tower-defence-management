import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundTriageRecord } from '../entities/inboundMessage/InboundTriageRecord';
import type { PendingFollowUp } from '../entities/inboundMessage/InboundPendingFollowUp';
import type { OpusCheckState } from '../services/inboundMessage/inboundOpusCheckSchedule';
import type { InboundOpusError } from '../services/inboundMessage/inboundOpusCheck';
import {
  buildInboundOpusCheckPrompt,
  inboundRuleFixTaskBodyOf,
  inboundRuleFixTaskTitleOf,
  isInboundOpusErrorForTriageCreatedIssue,
  packInboundOpusCheckBatches,
  parseInboundOpusCheckOutput,
} from '../services/inboundMessage/inboundOpusCheck';
import { INBOUND_TRIAGE_PROMPT_MAX_BYTES } from '../services/inboundMessage/inboundTriage';
import {
  initialOpusCheckState,
  isOpusCheckDue,
  opusCheckStateForFingerprint,
  opusCheckStateAfter,
} from '../services/inboundMessage/inboundOpusCheckSchedule';
import {
  inboundNewTaskBodyOf,
  inboundNewTaskTitleOf,
  inboundTaskCommentBodyOf,
} from '../services/inboundMessage/inboundTaskComment';
import { newTaskLabelNamesOf } from '../services/inboundMessage/inboundNewTaskLabelNames';
import type { InboundOpusCheckStateRepository } from './adapter-interfaces/InboundOpusCheckStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { isInboundDigestIssueTitle } from '../services/inboundMessage/inboundDigestIssue';
import { inboundTriageDecisionHasEffect } from '../services/inboundMessage/inboundOpusCheck';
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
      batchFailureReason: string | null;
      inputTokens: number;
      outputTokens: number;
      nextDueAtIso: string | null;
      dryRun: boolean;
    }
  | {
      kind: 'failed';
      reason: string;
      nextDueAtIso: string;
      dryRun: boolean;
      skippedRecordCount?: number;
    };
const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
const isIssueInTaskRepository = (
  issueUrl: string,
  taskRepository: string,
): boolean => {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/\d+$/.exec(
    issueUrl,
  );
  return match !== null && `${match[1]}/${match[2]}` === taskRepository;
};
const isAllowedFollowUpDestination = (input: {
  issueUrl: string;
  candidateIssueUrl: string | null;
  taskRepository: string;
}): boolean =>
  input.issueUrl === input.candidateIssueUrl ||
  isIssueInTaskRepository(input.issueUrl, input.taskRepository);
const isCalendarDeclineRecord = (record: InboundTriageRecord): boolean =>
  record.message.origin === 'calendarDecline';
const rawRecordCountForNonDeclineCount = (
  records: InboundTriageRecord[],
  nonDeclineCount: number,
): number => {
  let remaining = nonDeclineCount;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined || isCalendarDeclineRecord(record)) continue;
    if (remaining === 0) return index;
    remaining -= 1;
  }
  return records.length;
};
const recordsWithDerivedIssueCreatedByTriage = async (
  records: InboundTriageRecord[],
  taskRepository: InboundTaskRepository,
): Promise<{
  records: InboundTriageRecord[];
  failures: { record: InboundTriageRecord; error: unknown }[];
}> => {
  const issueCreatedFromInboundMessage =
    taskRepository.issueCreatedFromInboundMessage?.bind(taskRepository);
  if (issueCreatedFromInboundMessage === undefined)
    return { records, failures: [] };
  const results = await Promise.all(
    records.map(async (record) => {
      if (
        record.category !== 'action' ||
        record.issueUrl === null ||
        record.issueCreatedByTriage === true
      )
        return { record };
      try {
        if (
          await issueCreatedFromInboundMessage(record.issueUrl, record.message)
        )
          return {
            record: { ...record, issueCreatedByTriage: true as const },
          };
        return { record };
      } catch (error) {
        return { record, error };
      }
    }),
  );
  return {
    records: results.map(({ record }) => record),
    failures: results.flatMap((result) =>
      'error' in result ? [{ record: result.record, error: result.error }] : [],
    ),
  };
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isPendingFollowUp = (value: unknown): value is PendingFollowUp => {
  if (!isRecord(value) || !isRecord(value.message)) return false;
  const message = value.message;
  return (
    typeof message.messageId === 'string' &&
    typeof message.channel === 'string' &&
    typeof message.conversationId === 'string' &&
    typeof message.senderAddress === 'string' &&
    typeof message.sentAtIso === 'string' &&
    typeof message.subject === 'string' &&
    typeof message.body === 'string' &&
    Array.isArray(message.labelIds) &&
    message.labelIds.every((labelId) => typeof labelId === 'string') &&
    typeof message.isSentByMailbox === 'boolean' &&
    ['action', 'record', 'ignore'].includes(String(value.correctCategory)) &&
    (value.correctIssueUrl === null ||
      typeof value.correctIssueUrl === 'string') &&
    typeof value.reason === 'string'
  );
};
const isOpusCheckState = (value: unknown): value is OpusCheckState =>
  isRecord(value) &&
  typeof value.startedAtIso === 'string' &&
  (!('checkFingerprint' in value) ||
    typeof value.checkFingerprint === 'string') &&
  typeof value.checksCompleted === 'number' &&
  Number.isFinite(value.checksCompleted) &&
  Object.hasOwn(value, 'lastCheckedAtIso') &&
  (value.lastCheckedAtIso === null ||
    typeof value.lastCheckedAtIso === 'string') &&
  Object.hasOwn(value, 'nextDueAtIso') &&
  (value.nextDueAtIso === null || typeof value.nextDueAtIso === 'string') &&
  typeof value.stable === 'boolean' &&
  (value.lastFailureAtIso === null ||
    typeof value.lastFailureAtIso === 'string') &&
  typeof value.totalInputTokens === 'number' &&
  Number.isFinite(value.totalInputTokens) &&
  typeof value.totalOutputTokens === 'number' &&
  Number.isFinite(value.totalOutputTokens) &&
  typeof value.consumedRecordCount === 'number' &&
  Number.isInteger(value.consumedRecordCount) &&
  value.consumedRecordCount >= 0 &&
  (value.consecutiveFailedChecks === undefined ||
    (typeof value.consecutiveFailedChecks === 'number' &&
      Number.isInteger(value.consecutiveFailedChecks) &&
      value.consecutiveFailedChecks >= 0)) &&
  (value.pendingFollowUps === undefined ||
    (Array.isArray(value.pendingFollowUps) &&
      value.pendingFollowUps.every(isPendingFollowUp))) &&
  (value.pendingRuleFixTask === undefined ||
    value.pendingRuleFixTask === null ||
    (isRecord(value.pendingRuleFixTask) &&
      typeof value.pendingRuleFixTask.title === 'string' &&
      typeof value.pendingRuleFixTask.body === 'string'));
const stateWithPendingFollowUps = (
  state: OpusCheckState,
  pendingFollowUps: PendingFollowUp[],
): OpusCheckState => Object.assign(state, { pendingFollowUps });
const appendRuleFixTaskBody = (
  task: { title: string; body: string },
  body: string,
): { title: string; body: string } => ({
  title: task.title,
  body: `${task.body}\n\n${body}`,
});
const hasPendingFollowUps = (state: OpusCheckState): boolean =>
  (state.pendingFollowUps?.length ?? 0) > 0 ||
  (state.pendingRuleFixTask !== undefined && state.pendingRuleFixTask !== null);
export class RunInboundTriageCheckUseCase {
  constructor(
    private readonly dependencies: {
      opusCheckStateRepository: InboundOpusCheckStateRepository;
      triageLogRepository: { readAll(): Promise<InboundTriageRecord[]> };
      triageRepository: InboundTriageRepository;
      taskRepository: InboundTaskRepository;
      inboundStatusWake?: {
        run(params: {
          issueUrl: string;
          message: InboundMessage;
          personToUs: boolean | null;
          commentedAt: Date;
        }): Promise<unknown>;
        retryPending?(): Promise<void>;
      };
    },
  ) {}
  private async isAllowedFollowUpDestination(input: {
    issueUrl: string;
    candidateIssueUrl: string | null;
    taskRepository: string;
  }): Promise<boolean> {
    const taskText =
      await this.dependencies.taskRepository.findTaskTextByIssueUrl?.(
        input.issueUrl,
      );
    return (
      (taskText === null ||
        taskText === undefined ||
        !isInboundDigestIssueTitle(taskText.title)) &&
      isAllowedFollowUpDestination(input)
    );
  }
  private async commentUnlessRecorded(
    issueUrl: string,
    message: InboundMessage,
    writtenByPerson: boolean | undefined,
  ): Promise<void> {
    const taskRepository = this.dependencies.taskRepository;
    if (
      taskRepository.inboundMessageRecordedOn !== undefined &&
      (await taskRepository.inboundMessageRecordedOn(issueUrl, message))
    )
      return;
    await taskRepository.commentOnTask(
      issueUrl,
      inboundTaskCommentBodyOf(message),
    );
    const statusWake = this.dependencies.inboundStatusWake;
    if (statusWake === undefined) return;
    if (writtenByPerson === undefined)
      console.error(
        `RunInboundTriageCheckUseCase: the record of message ${message.messageId} has no writtenByPerson; ${issueUrl} is not moved to Awaiting Workspace`,
      );
    try {
      await statusWake.run({
        issueUrl,
        message,
        personToUs: writtenByPerson ?? null,
        commentedAt: new Date(),
      });
    } catch (error) {
      console.error(
        `RunInboundTriageCheckUseCase: moving ${issueUrl} to Awaiting Workspace failed after the comment for message ${message.messageId} was written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  private async createTaskUnlessCreated(
    project: InboundIngestProjectConfig,
    message: InboundMessage,
  ): Promise<void> {
    const taskRepository = this.dependencies.taskRepository;
    if (
      taskRepository.findTaskCreatedFromInboundMessage !== undefined &&
      (await taskRepository.findTaskCreatedFromInboundMessage({
        taskRepository: project.taskRepository,
        message,
      })) !== null
    )
      return;
    const title = inboundNewTaskTitleOf(message);
    await taskRepository.createTask({
      taskRepository: project.taskRepository,
      title,
      body: inboundNewTaskBodyOf(message),
      labelNames: newTaskLabelNamesOf({ title, project }),
    });
  }
  async execute(input: {
    nowIso: string;
    opusModel: string;
    rulesText: string;
    criteriaText: string;
    project: InboundIngestProjectConfig;
    dryRun: boolean;
    checkFingerprint: string;
  }): Promise<RunInboundTriageCheckResult> {
    if (!input.dryRun && this.dependencies.inboundStatusWake?.retryPending)
      await this.dependencies.inboundStatusWake
        .retryPending()
        .catch((error: unknown) =>
          console.error(
            `RunInboundTriageCheckUseCase: retrying the pending Status moves failed: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    const persistedState =
      await this.dependencies.opusCheckStateRepository.read();
    let state: OpusCheckState;
    if (persistedState === null) {
      state = {
        ...initialOpusCheckState(input.nowIso),
        checkFingerprint: input.checkFingerprint,
      };
      if (!input.dryRun)
        await this.dependencies.opusCheckStateRepository.write(state);
    } else {
      if (!isOpusCheckState(persistedState))
        throw new Error('inbound Opus state has an unexpected shape');
      state = persistedState;
    }
    const fingerprintState = opusCheckStateForFingerprint({
      state,
      checkFingerprint: input.checkFingerprint,
      nowIso: input.nowIso,
    });
    if (fingerprintState.reset) {
      state = fingerprintState.state;
      if (!input.dryRun)
        await this.dependencies.opusCheckStateRepository.write(state);
      return { kind: 'notDue', nextDueAtIso: state.nextDueAtIso };
    }
    if (state.stable && !hasPendingFollowUps(state)) return { kind: 'stable' };
    if (!isOpusCheckDue(state, input.nowIso))
      return { kind: 'notDue', nextDueAtIso: state.nextDueAtIso };
    const selectedWindow = (
      await this.dependencies.triageLogRepository.readAll()
    ).slice(state.consumedRecordCount);
    const derivedIssueCreatedByTriage =
      await recordsWithDerivedIssueCreatedByTriage(
        selectedWindow,
        this.dependencies.taskRepository,
      );
    const window = derivedIssueCreatedByTriage.records.filter(
      (record) => !isCalendarDeclineRecord(record),
    );
    const existingPendingFollowUps: PendingFollowUp[] =
      state.pendingFollowUps ?? [];
    const failedFollowUps: { messageId: string; reason: string }[] = [];
    for (const failure of derivedIssueCreatedByTriage.failures)
      if (!isCalendarDeclineRecord(failure.record))
        failedFollowUps.push({
          messageId: failure.record.message.messageId,
          reason: `created-by-triage lookup failed: ${reasonOf(failure.error)}`,
        });
    const pendingFollowUps: PendingFollowUp[] = input.dryRun
      ? [...existingPendingFollowUps]
      : [];
    let pendingRuleFixTask = state.pendingRuleFixTask ?? null;
    if (pendingRuleFixTask !== null) {
      const retriedRuleFixTask = pendingRuleFixTask;
      try {
        if (!input.dryRun)
          await this.dependencies.taskRepository.createTask({
            taskRepository: input.project.taskRepository,
            title: retriedRuleFixTask.title,
            body: retriedRuleFixTask.body,
            labelNames: newTaskLabelNamesOf({
              title: retriedRuleFixTask.title,
              project: input.project,
            }),
          });
        if (!input.dryRun) pendingRuleFixTask = null;
      } catch (error) {
        failedFollowUps.push({ messageId: '', reason: reasonOf(error) });
      }
    }
    for (const pending of existingPendingFollowUps) {
      try {
        if (pending.correctCategory !== 'ignore' && !input.dryRun) {
          if (
            pending.correctIssueUrl !== null &&
            !(await this.isAllowedFollowUpDestination({
              issueUrl: pending.correctIssueUrl,
              candidateIssueUrl: null,
              taskRepository: input.project.taskRepository,
            }))
          ) {
            failedFollowUps.push({
              messageId: pending.message.messageId,
              reason: `destination ${pending.correctIssueUrl} is not allowed`,
            });
            continue;
          }
          if (pending.correctIssueUrl !== null)
            await this.commentUnlessRecorded(
              pending.correctIssueUrl,
              pending.message,
              pending.writtenByPerson,
            );
          else
            await this.createTaskUnlessCreated(input.project, pending.message);
        }
        if (input.dryRun) continue;
      } catch (error) {
        failedFollowUps.push({
          messageId: pending.message.messageId,
          reason: reasonOf(error),
        });
        pendingFollowUps.push(pending);
      }
    }
    if (state.stable && hasPendingFollowUps(state)) {
      const next = stateWithPendingFollowUps({ ...state }, pendingFollowUps);
      next.pendingRuleFixTask = pendingRuleFixTask;
      next.nextDueAtIso = hasPendingFollowUps(next)
        ? new Date(Date.parse(input.nowIso) + 3600000).toISOString()
        : null;
      if (!input.dryRun)
        await this.dependencies.opusCheckStateRepository.write(next);
      return {
        kind: 'checked',
        checkedAtIso: input.nowIso,
        recordsChecked: 0,
        leftoverRecordCount: 0,
        errors: [],
        followUps: [],
        ruleFixTaskTitle: null,
        failedFollowUps,
        batchFailureReason: null,
        inputTokens: 0,
        outputTokens: 0,
        nextDueAtIso: next.nextDueAtIso,
        dryRun: input.dryRun,
      };
    }
    let sentRecords: InboundTriageRecord[] = [];
    let errors: InboundOpusError[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    let batchFailureReason: string | null = null;
    let processedBatchCount = 0;
    let consumedRecordCount = 0;
    const isolationMode = (state.consecutiveFailedChecks ?? 0) > 0;
    let batches: InboundTriageRecord[][];
    try {
      batches = packInboundOpusCheckBatches({
        rulesText: input.rulesText,
        criteriaText: input.criteriaText,
        records: window,
      });
    } catch (error) {
      const next = opusCheckStateAfter({
        state,
        checkedAtIso: input.nowIso,
        outcome: {
          kind: 'failed',
          reason: reasonOf(error),
          unparseable: false,
        },
        usage: { inputTokens, outputTokens },
        sentRecordCount: sentRecords.length,
        hasLeftover: false,
      });
      stateWithPendingFollowUps(next, pendingFollowUps);
      next.pendingRuleFixTask = pendingRuleFixTask;
      if (!input.dryRun)
        await this.dependencies.opusCheckStateRepository.write(next);
      const skippedRecordCount =
        next.consumedRecordCount - state.consumedRecordCount;
      return {
        kind: 'failed',
        reason: reasonOf(error),
        nextDueAtIso: next.nextDueAtIso ?? input.nowIso,
        dryRun: input.dryRun,
        ...(skippedRecordCount > 0 ? { skippedRecordCount } : {}),
      };
    }
    const batchesToSend =
      window.length === 0
        ? []
        : isolationMode
          ? [(batches[0] ?? []).slice(0, 1)]
          : batches;
    for (const batch of batchesToSend) {
      let outputReceived = false;
      const prompt = buildInboundOpusCheckPrompt({
        rulesText: input.rulesText,
        criteriaText: input.criteriaText,
        records: batch,
      });
      if (Buffer.byteLength(prompt, 'utf8') > INBOUND_TRIAGE_PROMPT_MAX_BYTES) {
        for (const record of batch)
          failedFollowUps.push({
            messageId: record.message.messageId,
            reason: 'Opus check prompt exceeds the byte limit',
          });
        consumedRecordCount += batch.length;
        processedBatchCount += 1;
        continue;
      }
      try {
        const run = await this.dependencies.triageRepository.runTriage({
          model: input.opusModel,
          prompt,
        });
        inputTokens += run.inputTokens;
        outputTokens += run.outputTokens;
        outputReceived = true;
        const batchErrors = parseInboundOpusCheckOutput(
          run.rawText,
          new Set(batch.map((record) => record.message.messageId)),
        );
        sentRecords = [...sentRecords, ...batch];
        consumedRecordCount += batch.length;
        errors = [
          ...errors,
          ...batchErrors.filter(
            (error) =>
              !isInboundOpusErrorForTriageCreatedIssue({
                error,
                record:
                  batch.find(
                    (record) => record.message.messageId === error.messageId,
                  ) ?? null,
              }),
          ),
        ];
        processedBatchCount += 1;
      } catch (error) {
        if (processedBatchCount === 0) {
          const next = opusCheckStateAfter({
            state,
            checkedAtIso: input.nowIso,
            outcome: {
              kind: 'failed',
              reason: reasonOf(error),
              unparseable: outputReceived && batch.length > 0,
            },
            usage: { inputTokens, outputTokens },
            sentRecordCount: rawRecordCountForNonDeclineCount(
              selectedWindow,
              batch.length,
            ),
            hasLeftover: false,
          });
          stateWithPendingFollowUps(next, pendingFollowUps);
          next.pendingRuleFixTask = pendingRuleFixTask;
          if (!input.dryRun)
            await this.dependencies.opusCheckStateRepository.write(next);
          const skippedRecordCount =
            next.consumedRecordCount - state.consumedRecordCount;
          return {
            kind: 'failed',
            reason: reasonOf(error),
            nextDueAtIso: next.nextDueAtIso ?? input.nowIso,
            dryRun: input.dryRun,
            ...(skippedRecordCount > 0 ? { skippedRecordCount } : {}),
          };
        }
        batchFailureReason = reasonOf(error);
        break;
      }
    }
    const recordsByMessageId = new Map(
      sentRecords.map((record) => [record.message.messageId, record]),
    );
    const effectfulErrors = errors.filter((error) => {
      const record = recordsByMessageId.get(error.messageId);
      return (
        (record !== undefined &&
          inboundTriageDecisionHasEffect(record.category, record.issueUrl)) ||
        inboundTriageDecisionHasEffect(
          error.correctCategory,
          error.correctIssueUrl,
        )
      );
    });
    const followUps: InboundOpusFollowUp[] = [];
    let ruleFixTaskTitle: string | null = null;
    for (const error of errors) {
      const record = recordsByMessageId.get(error.messageId);
      if (!record) continue;
      if (
        error.correctCategory === 'ignore' ||
        (error.correctCategory === 'record' && error.correctIssueUrl === null)
      ) {
        followUps.push({ messageId: error.messageId, kind: 'none' });
        continue;
      }
      try {
        if (error.correctIssueUrl !== null) {
          if (
            !(await this.isAllowedFollowUpDestination({
              issueUrl: error.correctIssueUrl,
              candidateIssueUrl: record.issueUrl,
              taskRepository: input.project.taskRepository,
            }))
          ) {
            failedFollowUps.push({
              messageId: error.messageId,
              reason: `destination ${error.correctIssueUrl} is not allowed`,
            });
            continue;
          }
          followUps.push({
            messageId: error.messageId,
            kind: 'commentOnTask',
            issueUrl: error.correctIssueUrl,
          });
          if (!input.dryRun)
            await this.commentUnlessRecorded(
              error.correctIssueUrl,
              record.message,
              record.writtenByPerson,
            );
        } else {
          followUps.push({ messageId: error.messageId, kind: 'createTask' });
          if (!input.dryRun)
            await this.createTaskUnlessCreated(input.project, record.message);
        }
      } catch (failure) {
        failedFollowUps.push({
          messageId: error.messageId,
          reason: reasonOf(failure),
        });
        pendingFollowUps.push({
          message: record.message,
          writtenByPerson: record.writtenByPerson,
          correctCategory: error.correctCategory,
          correctIssueUrl: error.correctIssueUrl,
          reason: error.reason,
        });
      }
    }
    if (effectfulErrors.length > 0) {
      ruleFixTaskTitle = inboundRuleFixTaskTitleOf(input.nowIso);
      const ruleFixTaskBody = inboundRuleFixTaskBodyOf({
        errors: effectfulErrors,
        recordsByMessageId,
      });
      if (pendingRuleFixTask !== null) {
        pendingRuleFixTask = appendRuleFixTaskBody(
          pendingRuleFixTask,
          ruleFixTaskBody,
        );
      } else {
        try {
          if (!input.dryRun)
            await this.dependencies.taskRepository.createTask({
              taskRepository: input.project.taskRepository,
              title: ruleFixTaskTitle,
              body: ruleFixTaskBody,
              labelNames: newTaskLabelNamesOf({
                title: ruleFixTaskTitle,
                project: input.project,
              }),
            });
        } catch (failure) {
          failedFollowUps.push({ messageId: '', reason: reasonOf(failure) });
          pendingRuleFixTask = {
            title: ruleFixTaskTitle,
            body: ruleFixTaskBody,
          };
        }
      }
    }
    const leftoverRecordCount = window.length - sentRecords.length;
    const declineOnlyWindow =
      selectedWindow.length > 0 &&
      selectedWindow.every(isCalendarDeclineRecord);
    const next = declineOnlyWindow
      ? {
          ...state,
          consumedRecordCount:
            state.consumedRecordCount + selectedWindow.length,
          lastCheckedAtIso: input.nowIso,
          nextDueAtIso: new Date(
            Date.parse(input.nowIso) + 3600000,
          ).toISOString(),
          consecutiveFailedChecks: 0,
        }
      : opusCheckStateAfter({
          state,
          checkedAtIso: input.nowIso,
          outcome:
            effectfulErrors.length === 0
              ? { kind: 'zeroErrors' }
              : { kind: 'errors', errorCount: effectfulErrors.length },
          usage: { inputTokens, outputTokens },
          sentRecordCount: rawRecordCountForNonDeclineCount(
            selectedWindow,
            consumedRecordCount,
          ),
          hasLeftover: leftoverRecordCount > 0 || batchFailureReason !== null,
        });
    stateWithPendingFollowUps(next, pendingFollowUps);
    next.pendingRuleFixTask = pendingRuleFixTask;
    if (next.stable)
      next.nextDueAtIso = hasPendingFollowUps(next)
        ? new Date(Date.parse(input.nowIso) + 3600000).toISOString()
        : null;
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
      batchFailureReason,
      inputTokens,
      outputTokens,
      nextDueAtIso: next.nextDueAtIso,
      dryRun: input.dryRun,
    };
  }
}
