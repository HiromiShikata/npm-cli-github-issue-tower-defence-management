import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';

import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { withDistinctiveNameExtraction } from './inboundTriageTestHelper';

const project: InboundIngestProjectConfig = {
  projectCode: 'placeholder',
  taskRepository: 'placeholder/tasks',
  projectUrl: 'https://github.com/users/placeholder/projects/7',
  criteriaFilePath: '/placeholder',
  skipLabelIds: [],
  newTaskLabelNames: ['placeholder'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

type ChatMessage = InboundMessage & { chatSpaceName?: string };

const chatMessage = (status: number): ChatMessage => ({
  messageId: `spaces/placeholder/messages/${status}`,
  channel: 'chat',
  conversationId: 'spaces/placeholder/threads/placeholder',
  senderAddress: 'users/placeholder-owner',
  senderDisplayName: 'Placeholder Owner',
  sentAtIso: '2026-12-18T10:00:00Z',
  subject: '',
  body: 'placeholder answer',
  labelIds: [],
  isSentByMailbox: false,
  chatSpaceName: 'spaces/placeholder',
});

class ChatLookupError extends Error {
  readonly retryable: boolean;
  readonly status: number;
  readonly spaceName: string;

  constructor(status: number, retryable: boolean) {
    super(`HTTP ${status}`);
    this.retryable = retryable;
    this.status = status;
    this.spaceName = 'spaces/placeholder';
  }
}

const createHarness = (
  error: ChatLookupError,
  spaceLookup: (spaceName: string) => Promise<boolean> = async () => {
    throw error;
  },
) => {
  const processed = new Set<string>();
  const recorded: InboundThreadAnswer[] = [];
  const logged: string[] = [];
  const triage = jest.fn(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: `spaces/placeholder/messages/${error.status}`,
          category: 'ignore',
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => ({
      issueUrl: 'https://placeholder.invalid/tasks/1',
      title: 'placeholder',
    })),
  };
  const dependencies = {
    triageRepository: {
      runTriage: withDistinctiveNameExtraction(triage),
    } satisfies InboundTriageRepository,
    taskRepository,
    processedStateRepository: {
      isProcessed: async (key: string) => processed.has(key),
      markProcessed: async (keys: string[]) =>
        keys.forEach((key) => processed.add(key)),
    } satisfies InboundProcessedStateRepository,
    threadAnswerRepository: {
      readAnswers: async () => recorded,
      recordAnswer: async (answer: InboundThreadAnswer) => {
        recorded.push(answer);
      },
    } satisfies InboundThreadAnswerRepository,
    chatSpaceRepository: {
      isDirectMessageSpace: spaceLookup,
    },
    errorSink: (value: unknown) => {
      logged.push(String(value));
    },
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  };
  const useCase = new ProcessInboundMessagesUseCase(dependencies);
  return {
    execute: () =>
      useCase.execute({
        project,
        triageModel: 'placeholder-model',
        criteriaText: 'placeholder criteria',
        messages: [chatMessage(error.status)],
        reserveNewTask: () => true,
        ownerSenderIds: ['users/placeholder-owner'],
      }),
    processed,
    recorded,
    logged,
    triage,
  };
};

describe('ProcessInboundMessagesUseCase chat lookup failure handling', () => {
  it.each([400, 404])(
    'records a thread answer, marks the message processed, logs HTTP %s, and still runs triage',
    async (status) => {
      const h = createHarness(new ChatLookupError(status, false));
      const result = await h.execute();

      expect(h.recorded).toEqual([
        {
          threadKey: 'spaces/placeholder/threads/placeholder',
          answeredAtIso: '2026-12-18T10:00:00Z',
        },
      ]);
      expect(
        h.processed.has(`chat:spaces/placeholder/messages/${status}`),
      ).toBe(true);
      expect(h.logged.join('\n')).toEqual(
        expect.stringContaining('spaces/placeholder'),
      );
      expect(h.logged.join('\n')).toEqual(
        expect.stringContaining(String(status)),
      );
      expect(h.triage).toHaveBeenCalledTimes(1);
      expect(result.outcomes).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ outcome: 'failed' }),
        ]),
      );
    },
  );

  it.each([401, 403])(
    'records a thread-key answer, processes the message, and runs triage after HTTP %s lookup failure',
    async (status) => {
      const h = createHarness(new ChatLookupError(status, false));
      const result = await h.execute();

      expect(h.recorded).toEqual([
        {
          threadKey: 'spaces/placeholder/threads/placeholder',
          answeredAtIso: '2026-12-18T10:00:00Z',
        },
      ]);
      expect(
        h.processed.has(`chat:spaces/placeholder/messages/${status}`),
      ).toBe(true);
      expect(h.triage).toHaveBeenCalledTimes(1);
      expect(result.outcomes).toEqual([
        {
          messageKey: `chat:spaces/placeholder/messages/${status}`,
          outcome: 'ignored',
        },
      ]);
    },
  );

  it.each([408, 429, 500])(
    'does not record, process, or triage after retryable HTTP %s lookup failure, then records under the direct-message-space key after success',
    async (status) => {
      const spaceLookup = jest
        .fn<Promise<boolean>, [string]>()
        .mockRejectedValueOnce(new ChatLookupError(status, true))
        .mockResolvedValueOnce(true);
      const h = createHarness(new ChatLookupError(status, true), spaceLookup);
      await h.execute();

      expect(h.recorded).toEqual([]);
      expect(
        h.processed.has(`chat:spaces/placeholder/messages/${status}`),
      ).toBe(false);
      expect(h.triage).not.toHaveBeenCalled();

      await h.execute();

      expect(h.recorded).toEqual([
        {
          threadKey: 'directMessageSpace:spaces/placeholder',
          answeredAtIso: '2026-12-18T10:00:00Z',
        },
      ]);
      expect(
        h.processed.has(`chat:spaces/placeholder/messages/${status}`),
      ).toBe(true);
    },
  );
});
