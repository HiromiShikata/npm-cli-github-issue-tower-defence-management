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
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

type ChatMessage = InboundMessage & { chatSpaceName?: string };

const chatMessage = (overrides: Partial<ChatMessage>): ChatMessage => ({
  messageId: 'spaces/A/messages/M1',
  channel: 'chat',
  conversationId: 'spaces/A/threads/T1',
  senderAddress: 'users/999',
  senderDisplayName: 'Someone',
  sentAtIso: '2026-12-18T10:00:00Z',
  subject: '',
  body: 'hello',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

const ignoreJudgement = (messageId: string) =>
  JSON.stringify({ judgements: [{ messageId, category: 'ignore' }] });

const harness = (args: {
  messages: ChatMessage[];
  ownerSenderIds?: readonly string[];
  spaceLookup?: (spaceName: string) => Promise<boolean>;
  withChatSpaceRepository?: boolean;
  recordAnswerError?: Error;
}) => {
  const processed = new Set<string>();
  const recorded: InboundThreadAnswer[] = [];
  const triage = jest.fn(async () => ({
    rawText: ignoreJudgement('spaces/A/messages/M1'),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => ({
      issueUrl: 'https://github.com/o/r/issues/9',
      title: 'new',
    })),
  };
  const triageRepository: InboundTriageRepository = { runTriage: triage };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => processed.has(key),
    markProcessed: async (keys) => {
      keys.forEach((key) => processed.add(key));
    },
  };
  const recordAnswer = jest.fn(async (answer: InboundThreadAnswer) => {
    if (args.recordAnswerError) throw args.recordAnswerError;
    recorded.push(answer);
  });
  const threadAnswerRepository: InboundThreadAnswerRepository = {
    readAnswers: async () => recorded,
    recordAnswer,
  };
  const isDirectMessageSpace = jest.fn(
    args.spaceLookup ?? (async (_spaceName: string) => false),
  );
  const dependencies = {
    triageRepository,
    taskRepository,
    processedStateRepository,
    threadAnswerRepository,
    ...(args.withChatSpaceRepository === false
      ? {}
      : { chatSpaceRepository: { isDirectMessageSpace } }),
  };
  const useCase = new ProcessInboundMessagesUseCase(dependencies);
  return {
    execute: () =>
      useCase.execute({
        project,
        triageModel: 'claude-haiku-5-5',
        criteriaText: 'criteria',
        messages: args.messages,
        reserveNewTask: () => true,
        ownerSenderIds: args.ownerSenderIds ?? ['users/123'],
      }),
    triage,
    recordAnswer,
    isDirectMessageSpace,
    processed,
  };
};

describe('ProcessInboundMessagesUseCase owner reply keyed by chat space', () => {
  it('records a non-direct-message owner reply under its thread name', async () => {
    const h = harness({
      messages: [
        chatMessage({ senderAddress: 'users/123', chatSpaceName: 'spaces/A' }),
      ],
      spaceLookup: async () => false,
    });
    await h.execute();
    expect(h.recordAnswer).toHaveBeenCalledWith({
      threadKey: 'spaces/A/threads/T1',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
  });

  it.each([
    {
      name: 'owner-sent message',
      overrides: { senderAddress: 'users/123' },
    },
    {
      name: 'mailbox-sent message',
      overrides: { senderAddress: 'users/MAILBOX', isSentByMailbox: true },
    },
  ])(
    'records the $name in a direct-message space under the space key',
    async ({ overrides }) => {
      const h = harness({
        messages: [chatMessage({ ...overrides, chatSpaceName: 'spaces/A' })],
        spaceLookup: async () => true,
      });
      await h.execute();
      expect(h.isDirectMessageSpace).toHaveBeenCalledWith('spaces/A');
      expect(h.recordAnswer).toHaveBeenCalledWith({
        threadKey: 'directMessageSpace:spaces/A',
        answeredAtIso: '2026-12-18T10:00:00Z',
      });
    },
  );

  it('looks up the space parsed from conversationId when chatSpaceName is absent', async () => {
    const h = harness({
      messages: [
        chatMessage({
          senderAddress: 'users/123',
          conversationId: 'spaces/B/threads/T9',
        }),
      ],
      spaceLookup: async () => true,
    });
    await h.execute();
    expect(h.isDirectMessageSpace).toHaveBeenCalledWith('spaces/B');
    expect(h.recordAnswer).toHaveBeenCalledWith({
      threadKey: 'directMessageSpace:spaces/B',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
  });

  it('reports a failed outcome, records nothing and does not mark processed when the space lookup rejects', async () => {
    const h = harness({
      messages: [
        chatMessage({ senderAddress: 'users/123', chatSpaceName: 'spaces/A' }),
      ],
      spaceLookup: async () => {
        throw new Error('lookup unavailable');
      },
    });
    const { outcomes } = await h.execute();
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({
      messageKey: 'chat:spaces/A/messages/M1',
      outcome: 'failed',
    });
    const failedReason =
      outcomes[0]?.outcome === 'failed' ? outcomes[0].reason : '';
    expect(failedReason).toContain('lookup unavailable');
    expect(h.recordAnswer).not.toHaveBeenCalled();
    expect(h.triage).not.toHaveBeenCalled();
    expect(h.processed.has('chat:spaces/A/messages/M1')).toBe(false);
  });

  it('keeps a failed owner reply retryable and records it after a later lookup succeeds', async () => {
    const spaceLookup = jest
      .fn<Promise<boolean>, [string]>()
      .mockRejectedValueOnce(new Error('token rejected'))
      .mockResolvedValueOnce(true);
    const h = harness({
      messages: [
        chatMessage({ senderAddress: 'users/123', chatSpaceName: 'spaces/A' }),
      ],
      spaceLookup,
    });

    const first = await h.execute();
    const second = await h.execute();

    expect(first.outcomes[0]).toMatchObject({
      messageKey: 'chat:spaces/A/messages/M1',
      outcome: 'failed',
      reason: 'token rejected',
    });
    expect(second.outcomes).toEqual([
      { messageKey: 'chat:spaces/A/messages/M1', outcome: 'ignored' },
    ]);
    expect(h.recordAnswer).toHaveBeenCalledWith({
      threadKey: 'directMessageSpace:spaces/A',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
    expect(h.processed.has('chat:spaces/A/messages/M1')).toBe(true);
  });

  it('reports a missing service-account key as a per-message failure without failing construction', async () => {
    const h = harness({
      messages: [
        chatMessage({ senderAddress: 'users/123', chatSpaceName: 'spaces/A' }),
      ],
      spaceLookup: async () => {
        throw new Error('service-account key file is missing');
      },
    });

    const result = await h.execute();

    expect(result.outcomes).toEqual([
      {
        messageKey: 'chat:spaces/A/messages/M1',
        outcome: 'failed',
        reason: 'service-account key file is missing',
      },
    ]);
    expect(h.processed.has('chat:spaces/A/messages/M1')).toBe(false);
  });

  it('does not look up the space for a non-owner message', async () => {
    const h = harness({
      messages: [
        chatMessage({ senderAddress: 'users/999', chatSpaceName: 'spaces/A' }),
      ],
      spaceLookup: async () => true,
    });
    await h.execute();
    expect(h.isDirectMessageSpace).not.toHaveBeenCalled();
    expect(h.recordAnswer).not.toHaveBeenCalled();
  });

  it('keeps the released thread-name answer when service-account delegation is absent', async () => {
    const h = harness({
      messages: [
        chatMessage({ senderAddress: 'users/123', chatSpaceName: 'spaces/A' }),
      ],
      withChatSpaceRepository: false,
    });
    await h.execute();
    expect(h.isDirectMessageSpace).not.toHaveBeenCalled();
    expect(h.recordAnswer).toHaveBeenCalledWith({
      threadKey: 'spaces/A/threads/T1',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
  });
});
