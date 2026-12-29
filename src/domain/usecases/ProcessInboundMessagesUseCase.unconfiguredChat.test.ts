import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

type ChatMessage = InboundMessage;

const chatMessage = (overrides: Partial<ChatMessage>): ChatMessage => ({
  messageId: 'spaces/A/messages/M1',
  channel: 'chat',
  conversationId: 'malformed-conversation-id',
  senderAddress: 'users/123',
  senderDisplayName: 'Someone',
  sentAtIso: '2026-12-18T10:00:00Z',
  subject: '',
  body: 'hello',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

const harness = (messages: ChatMessage[]) => {
  const processed = new Set<string>();
  const recorded: InboundThreadAnswer[] = [];
  const triageRepository: InboundTriageRepository = {
    runTriage: async () => ({
      rawText: JSON.stringify({
        judgements: [{ messageId: 'spaces/A/messages/M1', category: 'ignore' }],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }),
  };
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: async () => [],
    searchOpenTasksRecordingConversation: async () => [],
    findTaskByExactTitleUpdatedSince: async () => null,
    commentOnTask: async () => undefined,
    createTask: async () => ({
      issueUrl: 'https://github.com/o/r/issues/9',
      title: 'new',
    }),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => processed.has(key),
    markProcessed: async (keys) => {
      keys.forEach((key) => processed.add(key));
    },
  };
  const threadAnswerRepository: InboundThreadAnswerRepository = {
    readAnswers: async () => recorded,
    recordAnswer: async (answer) => {
      recorded.push(answer);
    },
  };
  const useCase = new ProcessInboundMessagesUseCase({
    triageRepository,
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    threadAnswerRepository,
  });
  return {
    execute: () =>
      useCase.execute({
        project,
        triageModel: 'claude-haiku-5-5',
        criteriaText: 'criteria',
        messages,
        reserveNewTask: () => true,
        ownerSenderIds: ['users/123'],
      }),
    recorded,
  };
};

describe('ProcessInboundMessagesUseCase without chat delegation configuration', () => {
  it('records a malformed conversation id under its thread key', async () => {
    const h = harness([chatMessage({})]);

    await h.execute();

    expect(h.recorded).toEqual([
      {
        threadKey: 'malformed-conversation-id',
        answeredAtIso: '2026-12-18T10:00:00Z',
      },
    ]);
  });
});
