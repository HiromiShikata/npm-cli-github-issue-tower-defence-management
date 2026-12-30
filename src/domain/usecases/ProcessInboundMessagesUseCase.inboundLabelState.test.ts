import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import {
  ProcessInboundMessagesUseCase,
  type ProcessInboundMessagesDependencies,
} from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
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

describe('ProcessInboundMessagesUseCase no-reply label persistence', () => {
  it('calls the planned-label callback before committing the processed key on the work-not-needed path', async () => {
    const order: string[] = [];
    const plannedOutcomeNames: string[][] = [];
    const processed = new Set<string>();
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => {
        order.push('processed');
        keys.forEach((key) => processed.add(key));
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
        judge: async () => ({
          text: '{"workNeeded":false,"duty":"none","reason":"not needed","category":"ignore"}',
          inputTokens: 1,
          outputTokens: 1,
          latencyMs: 0,
        }),
      },
      config: { model: 'model', skillsDirectoryPath: '/unused-skills' },
      readDutiesText: () => 'duty',
      decisionLog: { append: async () => undefined },
    };
    const useCase = new ProcessInboundMessagesUseCase({
      triageRepository,
      taskRepository,
      processedStateRepository,
      threadIdOfRfcMessageId: async () => null,
      workNeedGate,
      skippedMessageLog: { append: async () => undefined },
    });

    await useCase.execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message],
      reserveNewTask: () => true,
      onBeforeProcessedMark: (_messageKey, outcomes) => {
        order.push('planned-label');
        plannedOutcomeNames.push(outcomes.map(({ outcome }) => outcome));
      },
    });

    expect(order).toEqual(['planned-label', 'processed']);
    expect(plannedOutcomeNames).toEqual([['ignored']]);
    expect(processed).toEqual(new Set(['gmail:message-one']));
  });
});
