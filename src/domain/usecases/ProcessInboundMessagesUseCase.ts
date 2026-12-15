import type {
  CandidateTask,
  InboundMessage,
  InboundTriageJudgement,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import { mergeCandidateTasks } from '../services/inboundMessage/inboundCandidateTaskMatch';
import { isSkippedInboundMessage } from '../services/inboundMessage/inboundMessageSkip';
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
import { candidateSearchTermsOf } from '../services/inboundMessage/inboundCandidateSearchTerms';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';

export type InboundOutcomeBody =
  | { outcome: 'skipped' }
  | { outcome: 'recordedWithoutDestination' }
  | { outcome: 'recorded'; issueUrl: string }
  | { outcome: 'actionOnExistingTask'; issueUrl: string }
  | { outcome: 'taskCreated'; issueUrl: string }
  | { outcome: 'rateLimited' }
  | {
      outcome: 'searchRateLimited';
      reason: string;
      resetAtEpochSeconds: number | null;
    }
  | { outcome: 'ignored' }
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
};

const errorReasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export class ProcessInboundMessagesUseCase {
  constructor(
    private readonly dependencies: ProcessInboundMessagesDependencies,
  ) {}

  async execute(input: {
    project: InboundIngestProjectConfig;
    triageModel: string;
    criteriaText: string;
    messages: InboundMessage[];
    reserveNewTask: () => boolean;
    releaseNewTaskReservation?: () => void;
  }): Promise<ProcessInboundMessagesResult> {
    const outcomes: InboundMessageOutcome[] = [];
    const triageUsages: InboundTriageUsage[] = [];
    const createdBySameMatter = new Map<string, CandidateTask>();
    const aiItems: InboundTriageBatchItem[] = [];
    const state = this.dependencies.processedStateRepository;
    for (const message of input.messages) {
      const messageKey = inboundMessageKeyOf(message);
      if (await state.isProcessed(messageKey)) continue;
      if (isSkippedInboundMessage(message, input.project.skipLabelIds)) {
        await state.markProcessed([messageKey]);
        outcomes.push({ messageKey, outcome: 'skipped' });
        continue;
      }
      try {
        const item = await this.candidatesOf(message, input.project);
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
        input.reserveNewTask,
        input.releaseNewTaskReservation,
      );
    }
    return { outcomes, triageUsages };
  }

  private async candidatesOf(
    message: InboundMessage,
    project: InboundIngestProjectConfig,
  ): Promise<{ item: InboundTriageBatchItem }> {
    const terms = candidateSearchTermsOf(message);
    const threadMatched =
      terms.conversationId === null
        ? []
        : await this.dependencies.taskRepository.searchOpenTasksMentioning(
            project.taskRepository,
            terms.conversationId,
          );
    const spaceMatches =
      terms.spaceId === null
        ? []
        : await this.dependencies.taskRepository.searchOpenTasksMentioning(
            project.taskRepository,
            terms.spaceId,
          );
    const phoneMatches: CandidateTask[] = [];
    for (const phoneNumber of terms.phoneNumbers)
      phoneMatches.push(
        ...(await this.dependencies.taskRepository.searchOpenTasksMentioning(
          project.taskRepository,
          phoneNumber,
        )),
      );
    const senderAddressMatches =
      terms.senderAddress === null
        ? []
        : await this.dependencies.taskRepository.searchOpenTasksMentioning(
            project.taskRepository,
            terms.senderAddress,
          );
    const senderDisplayNameMatches =
      terms.senderDisplayName === null
        ? []
        : await this.dependencies.taskRepository.searchOpenTasksMentioning(
            project.taskRepository,
            terms.senderDisplayName,
          );
    const candidates = mergeCandidateTasks(threadMatched);
    const takenIssueUrls = new Set(candidates.map((task) => task.issueUrl));
    const searchGroups: readonly (readonly CandidateTask[])[] = [
      spaceMatches,
      phoneMatches,
      senderAddressMatches,
      senderDisplayNameMatches,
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
    reserveNewTask: () => boolean,
    releaseNewTaskReservation?: () => void,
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
        outcomes.push({
          messageKey: inboundMessageKeyOf(item.message),
          outcome: 'failed',
          reason,
        });
      }
      return;
    }
    if (unjudgedMessageIds.length > 0) {
      const unjudgedItems = aiItems.filter((item) =>
        unjudgedMessageIds.includes(item.message.messageId),
      );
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
        unjudgedMessageIds = retryResult.unjudgedMessageIds;
      } catch (error) {
        const reason = errorReasonOf(error);
        for (const item of unjudgedItems) {
          outcomes.push({
            messageKey: inboundMessageKeyOf(item.message),
            outcome: 'failed',
            reason,
          });
        }
        unjudgedMessageIds = [];
      }
    }
    const messageById = new Map(
      aiItems.map((item) => [item.message.messageId, item.message]),
    );
    for (const unjudgedId of unjudgedMessageIds) {
      const message = messageById.get(unjudgedId);
      if (message !== undefined) {
        outcomes.push({
          messageKey: inboundMessageKeyOf(message),
          outcome: 'unjudged',
          reason: 'triage returned no judgement for this message',
        });
      }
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
          reserveNewTask,
          releaseNewTaskReservation,
        );
        if (body.outcome !== 'rateLimited')
          await state.markProcessed([messageKey]);
        outcomes.push({ messageKey, ...body });
      } catch (error) {
        outcomes.push({
          messageKey,
          outcome: 'failed',
          reason: errorReasonOf(error),
        });
      }
    }
  }

  private async act(
    message: InboundMessage,
    judgement: InboundTriageJudgement,
    project: InboundIngestProjectConfig,
    createdBySameMatter: Map<string, CandidateTask>,
    reserveNewTask: () => boolean,
    releaseNewTaskReservation?: () => void,
  ): Promise<InboundOutcomeBody> {
    const tasks = this.dependencies.taskRepository;
    if (judgement.category === 'ignore') {
      return { outcome: 'ignored' };
    }
    if (judgement.destination.kind === 'withoutDestination') {
      return { outcome: 'recordedWithoutDestination' };
    }
    if (judgement.destination.kind === 'existingTask') {
      const issueUrl = judgement.destination.issueUrl;
      await tasks.commentOnTask(issueUrl, inboundTaskCommentBodyOf(message));
      return judgement.category === 'record'
        ? { outcome: 'recorded', issueUrl }
        : { outcome: 'actionOnExistingTask', issueUrl };
    }
    const matterKey = `${message.conversationId}\n${message.senderAddress}`;
    const alreadyCreated = createdBySameMatter.get(matterKey);
    if (alreadyCreated !== undefined) {
      await tasks.commentOnTask(
        alreadyCreated.issueUrl,
        inboundTaskCommentBodyOf(message),
      );
      return {
        outcome: 'actionOnExistingTask',
        issueUrl: alreadyCreated.issueUrl,
      };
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
    createdBySameMatter.set(matterKey, created);
    return { outcome: 'taskCreated', issueUrl: created.issueUrl };
  }
}
