import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundWorkNeedGateRepository } from './adapter-interfaces/InboundWorkNeedGateRepository';
import {
  ProcessInboundMessagesUseCase,
  type ProcessInboundMessagesDependencies,
} from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const message: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'thread-m1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-28T00:00:00Z',
  subject: 'Unnecessary message',
  body: 'No response is needed.',
  labelIds: [],
  isSentByMailbox: false,
};

describe('ProcessInboundMessagesUseCase no-reply label persistence', () => {
  it('records the planned label before processed state and replays it after a stop', async () => {
    const processed = new Set<string>();
    const plannedLabels: string[] = [];
    const appliedLabels: string[] = [];
    const callOrder: string[] = [];
    let stopAfterProcessedWrite = true;
    const markProcessed = async (keys: string[]) => {
      callOrder.push('processed');
      keys.forEach((key) => processed.add(key));
      if (stopAfterProcessedWrite) throw new Error('simulated stop');
    };
    const state: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed,
    };
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: async () => [],
      searchOpenTasksRecordingConversation: async () => [],
      searchOpenTasksMentioningSentMessages: async () => [],
      taskRecordsConversation: async () => false,
      findTaskByExactTitleUpdatedSince: async () => null,
      commentOnTask: async () => undefined,
      createTask: async () => ({
        issueUrl: 'https://example.com/issues/1',
        title: 'unused',
      }),
    };
    const triageRepository: InboundTriageRepository = {
      runTriage: async () => ({
        rawText: '{"judgements":[{"messageId":"m1","category":"ignore"}]}',
        inputTokens: 1,
        outputTokens: 1,
      }),
    };
    const workNeedGate: ProcessInboundMessagesDependencies['workNeedGate'] = {
      repository: {
        judge: (async () => ({
          text: '{"workNeeded":true,"duty":"inbound","reason":"needs triage"}',
          inputTokens: 1,
          outputTokens: 1,
          latencyMs: 0,
        })) as InboundWorkNeedGateRepository['judge'],
      },
      config: { model: 'model', skillsDirectoryPath: '/unused-skills' },
      readDutiesText: () => 'duty',
      decisionLog: { append: async () => undefined },
      skippedMessageLog: { append: async () => undefined },
    };
    const execute = (onBeforeProcessedMark?: Parameters<ProcessInboundMessagesUseCase['execute']>[0]['onBeforeProcessedMark']) =>
      new ProcessInboundMessagesUseCase({
        triageRepository,
        taskRepository,
        processedStateRepository: state,
        threadIdOfRfcMessageId: async () => null,
        workNeedGate,
      }).execute({
        project,
        triageModel: 'model',
        criteriaText: 'criteria',
        messages: [message],
        reserveNewTask: () => true,
        onBeforeProcessedMark,
      });

    await expect(
      execute((_key, outcomes) => {
        callOrder.push('planned-label');
        plannedLabels.push(outcomes[0].outcome);
      }),
    ).rejects.toThrow('simulated stop');
    expect(callOrder).toEqual(['planned-label', 'processed']);
    expect(plannedLabels).toEqual(['ignored']);

    stopAfterProcessedWrite = false;
    plannedLabels.forEach((label) => appliedLabels.push(label));
    await execute();
    expect(appliedLabels).toEqual(['ignored']);
  });
});
