import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 10,
};

const message: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'thread-m1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-25T00:00:00Z',
  subject: 'Matter update',
  body: 'Matter update requires action.',
  labelIds: [],
  isSentByMailbox: false,
};

describe('ProcessInboundMessagesUseCase redelivery', () => {
  it('does not comment when a new-task delivery is redelivered in flight', async () => {
    const processed = new Set<string>();
    const triage = jest.fn(async () => ({
      rawText: JSON.stringify({
        judgements: [
          { messageId: 'm1', category: 'action', candidateIssueUrl: 'new' },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/1',
      title: 'Matter task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask,
      createTask,
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    };
    const useCase = () =>
      new ProcessInboundMessagesUseCase({
        triageRepository: { runTriage: triage },
        taskRepository,
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
      });
    const input = {
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message],
      reserveNewTask: () => true,
    };

    const firstBatch = useCase().execute(input);
    const redeliveredBatch = useCase().execute(input);
    await Promise.all([firstBatch, redeliveredBatch]);

    expect(triage).toHaveBeenCalledTimes(1);
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).not.toHaveBeenCalled();
  });
});
