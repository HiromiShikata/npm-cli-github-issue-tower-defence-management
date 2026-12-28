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
  taskRepository: 'tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const message: InboundMessage = {
  messageId: 'message-one',
  channel: 'gmail',
  conversationId: 'conversation-one',
  senderAddress: 'sender',
  senderDisplayName: null,
  sentAtIso: '2026-12-28T00:00:00Z',
  subject: 'subject',
  body: 'No response is needed.',
  labelIds: [],
  isSentByMailbox: false,
};
const messageKey = `${message.channel}:${message.messageId}`;

describe('ProcessInboundMessagesUseCase no-reply label persistence', () => {
  it('records the planned label before processed state and replays it after a stop', async () => {
    const savedState = {
      processed: new Set<string>(),
      plannedLabels: [] as { messageKey: string; labelName: string }[],
    };
    const firstRunOrder: string[] = [];
    let processedWriteRejected = false;
    const firstProcessedState: InboundProcessedStateRepository = {
      isProcessed: async (key) => savedState.processed.has(key),
      markProcessed: async (keys) => {
        firstRunOrder.push('processed');
        keys.forEach((key) => savedState.processed.add(key));
        processedWriteRejected = true;
        throw new Error('simulated stop');
      },
    };
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: async () => [],
      searchOpenTasksRecordingConversation: async () => [],
      searchOpenTasksMentioningSentMessages: async () => [],
      taskRecordsConversation: async () => false,
      findTaskByExactTitleUpdatedSince: async () => null,
      commentOnTask: async () => undefined,
      createTask: async () => ({
        issueUrl: 'unused',
        title: 'unused',
      }),
    };
    const triageRepository: InboundTriageRepository = {
      runTriage: async () => ({
        rawText: JSON.stringify({
          judgements: [{ messageId: message.messageId, category: 'ignore' }],
        }),
        inputTokens: 1,
        outputTokens: 1,
      }),
    };
    const workNeedGate: ProcessInboundMessagesDependencies['workNeedGate'] = {
      repository: {
        judge: (async () => ({
          text: '{"workNeeded":false,"duty":null,"reason":"not needed"}',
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
    const firstRun = new ProcessInboundMessagesUseCase({
      triageRepository,
      taskRepository,
      processedStateRepository: firstProcessedState,
      threadIdOfRfcMessageId: async () => null,
      workNeedGate,
    });

    await firstRun.execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message],
      reserveNewTask: () => true,
      onBeforeProcessedMark: (messageKey, outcomes) => {
        firstRunOrder.push('planned-label');
        if (outcomes[0]?.outcome === 'ignored')
          savedState.plannedLabels.push({
            messageKey,
            labelName: 'no-action',
          });
      },
    });

    expect(firstRunOrder).toEqual(['planned-label', 'processed']);
    expect(processedWriteRejected).toBe(true);
    expect(savedState.plannedLabels).toEqual([
      { messageKey, labelName: 'no-action' },
    ]);

    const labelGateway = {
      addLabel: jest.fn((messageKey: string, labelName: string) => ({
        messageKey,
        labelName,
      })),
    };
    let restartedProcessedWrites = 0;
    const restartedProcessedState: InboundProcessedStateRepository = {
      isProcessed: async (key) => savedState.processed.has(key),
      markProcessed: async () => {
        restartedProcessedWrites += 1;
        throw new Error('processed write was repeated');
      },
    };
    const restartedDependencies: ProcessInboundMessagesDependencies & {
      labelGateway: typeof labelGateway;
    } = {
      triageRepository,
      taskRepository,
      processedStateRepository: restartedProcessedState,
      threadIdOfRfcMessageId: async () => null,
      workNeedGate,
      labelGateway,
    };
    await new ProcessInboundMessagesUseCase(restartedDependencies).execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message],
      reserveNewTask: () => true,
    });

    expect(labelGateway.addLabel).toHaveBeenCalledWith(messageKey, 'no-action');
    expect(restartedProcessedWrites).toBe(0);
    expect(labelGateway.addLabel.mock.results[0]?.value).toEqual({
      messageKey,
      labelName: 'no-action',
    });
  });
});
