import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';
import { InboundChatSpaceLookupError } from './adapter-interfaces/InboundChatSpaceRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'placeholder',
  taskRepository: 'placeholder/tasks',
  projectUrl: 'https://github.com/users/placeholder/projects/7',
  criteriaFilePath: '/placeholder/criteria',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const message: InboundMessage = {
  messageId: 'spaces/placeholder/messages/answer',
  channel: 'chat',
  conversationId: 'spaces/placeholder/threads/thread',
  senderAddress: 'users/placeholder-owner',
  senderDisplayName: 'Placeholder Owner',
  sentAtIso: '2026-12-20T00:00:00Z',
  subject: '',
  body: 'placeholder answer',
  labelIds: [],
  isSentByMailbox: false,
  chatSpaceName: 'spaces/placeholder',
};

describe('ProcessInboundMessagesUseCase fallback answer persistence', () => {
  it('leaves the message retryable when the permanent-lookup fallback write fails', async () => {
    const processed = new Set<string>();
    const recorded: InboundThreadAnswer[] = [];
    const recordAnswer = jest.fn(async (answer: InboundThreadAnswer) => {
      if (recorded.length === 0) throw new Error('fallback write unavailable');
      recorded.push(answer);
    });
    const useCase = new ProcessInboundMessagesUseCase({
      triageRepository: {
        runTriage: jest.fn(async () => ({
          rawText: JSON.stringify({
            judgements: [{ messageId: message.messageId, category: 'ignore' }],
          }),
          inputTokens: 1,
          outputTokens: 1,
        })),
      },
      taskRepository: {
        searchOpenTasksMentioning: jest.fn(async () => []),
        searchOpenTasksRecordingConversation: jest.fn(async () => []),
        findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
        commentOnTask: jest.fn(async () => undefined),
        createTask: jest.fn(async () => ({
          issueUrl: 'https://placeholder.invalid/task',
          title: 'placeholder',
        })),
      },
      processedStateRepository: {
        isProcessed: async (key) => processed.has(key),
        markProcessed: async (keys) =>
          keys.forEach((key) => processed.add(key)),
      },
      threadAnswerRepository: {
        readAnswers: jest.fn(async () => recorded),
        recordAnswer,
      },
      chatSpaceRepository: {
        isDirectMessageSpace: jest.fn(async () => {
          throw new InboundChatSpaceLookupError(
            'spaces/placeholder',
            404,
            false,
            'placeholder lookup failed',
          );
        }),
      },
      threadIdOfRfcMessageId: jest.fn(async () => null),
    });

    const result = await useCase.execute({
      project,
      triageModel: 'placeholder-model',
      criteriaText: 'placeholder criteria',
      messages: [message],
      reserveNewTask: () => true,
      ownerSenderIds: ['users/placeholder-owner'],
    });

    expect(result.outcomes).toEqual([
      {
        messageKey: 'chat:spaces/placeholder/messages/answer',
        outcome: 'failed',
        reason: 'fallback write unavailable',
      },
    ]);
    expect(processed.has('chat:spaces/placeholder/messages/answer')).toBe(
      false,
    );
    expect(recordAnswer).toHaveBeenCalledTimes(1);
  });
});
