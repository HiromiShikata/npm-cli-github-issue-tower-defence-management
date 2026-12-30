import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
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

const chatMessage = (
  messageId: string,
  chatSpaceName: string,
): ChatMessage => ({
  messageId,
  channel: 'chat',
  conversationId: `${chatSpaceName}/threads/placeholder-thread`,
  senderAddress: 'users/placeholder-owner',
  senderDisplayName: 'Placeholder Owner',
  sentAtIso: '2026-12-18T10:00:00Z',
  subject: '',
  body: 'placeholder answer',
  labelIds: [],
  isSentByMailbox: false,
  chatSpaceName,
});

class ChatLookupError extends Error {
  readonly retryable: boolean;
  readonly status: number | null;
  readonly code?: string;

  constructor(status: number | null, retryable: boolean, code?: string) {
    super(
      status === null ? 'missing service-account key file' : `HTTP ${status}`,
    );
    this.status = status;
    this.retryable = retryable;
    this.code = code;
  }
}

const createHarness = (
  spaceLookup: (spaceName: string) => Promise<boolean>,
  triageFailure?: Error,
  triageMessageId = 'spaces/placeholder-messages/transient',
) => {
  const processed = new Set<string>();
  const recorded: InboundThreadAnswer[] = [];
  const logged: string[] = [];
  const recordAnswer = jest.fn(async (answer: InboundThreadAnswer) => {
    recorded.push(answer);
  });
  const triage =
    triageFailure === undefined
      ? jest.fn(async () => ({
          rawText: JSON.stringify({
            judgements: [
              {
                messageId: triageMessageId,
                category: 'ignore',
              },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        }))
      : jest.fn().mockRejectedValue(triageFailure);
  const triageRepository: InboundTriageRepository = {
    runTriage: withDistinctiveNameExtraction(triage),
  };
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
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => processed.has(key),
    markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
  };
  const dependencies = {
    triageRepository,
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
    threadAnswerRepository: { readAnswers: async () => recorded, recordAnswer },
    chatSpaceRepository: { isDirectMessageSpace: spaceLookup },
    errorSink: (error: unknown) => logged.push(String(error)),
  };
  const useCase = new ProcessInboundMessagesUseCase(dependencies);
  return {
    execute: (messages: ChatMessage[]) =>
      useCase.execute({
        project,
        triageModel: 'placeholder-model',
        criteriaText: 'placeholder criteria',
        messages,
        reserveNewTask: () => true,
        ownerSenderIds: ['users/placeholder-owner'],
      }),
    recordAnswer,
    logged,
    processed,
    triage,
  };
};

describe('ProcessInboundMessagesUseCase permanent chat lookup failure', () => {
  it('does not mark a deferred message processed when the batch remains unjudged', async () => {
    const processed = new Set<string>();
    const triage = jest.fn(async () => ({
      rawText: '{"judgements":[]}',
      inputTokens: 1,
      outputTokens: 1,
    }));
    const ordinaryMessage: InboundMessage = {
      messageId: 'ordinary-message',
      channel: 'gmail',
      conversationId: 'ordinary-thread',
      senderAddress: 'ordinary@example.invalid',
      senderDisplayName: null,
      sentAtIso: '2026-12-18T10:00:00Z',
      subject: 'ordinary',
      body: 'ordinary message',
      labelIds: [],
      isSentByMailbox: false,
    };
    const deferredMessage = chatMessage(
      'deferred-message',
      'spaces/placeholder-deferred',
    );
    const useCase = new ProcessInboundMessagesUseCase({
      triageRepository: { runTriage: withDistinctiveNameExtraction(triage) },
      taskRepository: {
        searchOpenTasksMentioning: jest.fn(async () => []),
        searchOpenTasksRecordingConversation: jest.fn(async () => []),
        findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
        commentOnTask: jest.fn(async () => undefined),
        createTask: jest.fn(async () => ({
          issueUrl: 'https://placeholder.invalid/tasks/1',
          title: 'placeholder',
        })),
      },
      processedStateRepository: {
        isProcessed: async (key) => processed.has(key),
        markProcessed: async (keys) =>
          keys.forEach((key) => processed.add(key)),
      },
      threadAnswerRepository: {
        readAnswers: async () => [],
        recordAnswer: jest.fn(async () => undefined),
      },
      chatSpaceRepository: {
        isDirectMessageSpace: async () => {
          throw new ChatLookupError(404, false);
        },
      },
      threadIdOfRfcMessageId: jest.fn(async () => null),
      skippedMessageLog: { append: jest.fn(async () => undefined) },
    });

    const result = await useCase.execute({
      project,
      triageModel: 'placeholder-model',
      criteriaText: 'placeholder criteria',
      messages: [deferredMessage, ordinaryMessage],
      reserveNewTask: () => true,
      ownerSenderIds: ['users/placeholder-owner'],
    });

    expect(result.outcomes).toEqual(
      expect.arrayContaining([
        {
          messageKey: 'chat:deferred-message',
          outcome: 'unjudged',
          reason: 'triage returned no judgement for this message',
        },
        {
          messageKey: 'gmail:ordinary-message',
          outcome: 'unjudged',
          reason: 'triage returned no judgement for this message',
        },
      ]),
    );
    expect(processed.has('chat:deferred-message')).toBe(false);
    expect(processed.has('gmail:ordinary-message')).toBe(false);
  });

  it('does not mark the only deferred message processed when triage returns no judgement', async () => {
    const h = createHarness(async () => {
      throw new ChatLookupError(403, false);
    });
    const message = chatMessage(
      'spaces/placeholder-messages/deferred-only',
      'spaces/placeholder-deferred-only',
    );

    const result = await h.execute([message]);

    expect(result.outcomes).toEqual([
      {
        messageKey: 'chat:spaces/placeholder-messages/deferred-only',
        outcome: 'unjudged',
        reason: 'triage returned no judgement for this message',
      },
    ]);
    expect(
      h.processed.has('chat:spaces/placeholder-messages/deferred-only'),
    ).toBe(false);
  });

  it.each([401, 403])(
    'records a thread-key answer, processes the message, and runs triage after HTTP %s lookup failure',
    async (status) => {
      const h = createHarness(
        async () => {
          throw new ChatLookupError(status, false);
        },
        undefined,
        `spaces/placeholder-messages/permanent-${status}`,
      );
      const message = chatMessage(
        `spaces/placeholder-messages/permanent-${status}`,
        'spaces/placeholder-permanent',
      );

      const result = await h.execute([message]);

      expect(h.recordAnswer).toHaveBeenCalledWith({
        threadKey: 'spaces/placeholder-permanent/threads/placeholder-thread',
        answeredAtIso: '2026-12-18T10:00:00Z',
      });
      expect(
        h.processed.has(`chat:spaces/placeholder-messages/permanent-${status}`),
      ).toBe(true);
      expect(h.triage).toHaveBeenCalledTimes(1);
      expect(result.outcomes[0]).toEqual({
        messageKey: `chat:spaces/placeholder-messages/permanent-${status}`,
        outcome: 'ignored',
      });
    },
  );

  it('does not record, process, or triage after a retryable no-status lookup error, then records under the direct-message-space key after success', async () => {
    const spaceLookup = jest
      .fn<Promise<boolean>, [string]>()
      .mockRejectedValueOnce(new ChatLookupError(null, true, 'ESOCKETTIMEDOUT'))
      .mockResolvedValueOnce(true);
    const h = createHarness(
      spaceLookup,
      undefined,
      'spaces/placeholder-messages/transient-no-status',
    );
    const message = chatMessage(
      'spaces/placeholder-messages/transient-no-status',
      'spaces/placeholder-transient-no-status',
    );

    await h.execute([message]);

    expect(h.recordAnswer).not.toHaveBeenCalled();
    expect(h.triage).not.toHaveBeenCalled();
    expect(
      h.processed.has('chat:spaces/placeholder-messages/transient-no-status'),
    ).toBe(false);

    await h.execute([message]);

    expect(h.recordAnswer).toHaveBeenCalledWith({
      threadKey: 'directMessageSpace:spaces/placeholder-transient-no-status',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
    expect(
      h.processed.has('chat:spaces/placeholder-messages/transient-no-status'),
    ).toBe(true);
  });

  it('does not record, process, or triage after a retryable HTTP 503 lookup failure, then records under the direct-message-space key after success', async () => {
    const spaceLookup = jest
      .fn<Promise<boolean>, [string]>()
      .mockRejectedValueOnce(new ChatLookupError(503, true))
      .mockResolvedValueOnce(true);
    const h = createHarness(spaceLookup);
    const message = chatMessage(
      'spaces/placeholder-messages/transient',
      'spaces/placeholder-transient',
    );

    await h.execute([message]);

    expect(h.recordAnswer).not.toHaveBeenCalled();
    expect(h.triage).not.toHaveBeenCalled();
    expect(h.processed.has('chat:spaces/placeholder-messages/transient')).toBe(
      false,
    );

    await h.execute([message]);

    expect(h.recordAnswer).toHaveBeenCalledWith({
      threadKey: 'directMessageSpace:spaces/placeholder-transient',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
    expect(h.processed.has('chat:spaces/placeholder-messages/transient')).toBe(
      true,
    );
  });

  it('leaves the message unprocessed when triage fails after a permanent lookup failure', async () => {
    const h = createHarness(async () => {
      throw new ChatLookupError(404, false);
    }, new Error('triage failed'));
    const message = chatMessage(
      'spaces/placeholder-messages/triage-failure',
      'spaces/placeholder-lookup-failure',
    );

    const result = await h.execute([message]);

    expect(h.recordAnswer).toHaveBeenCalledWith({
      threadKey: 'spaces/placeholder-lookup-failure/threads/placeholder-thread',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
    expect(
      h.processed.has('chat:spaces/placeholder-messages/triage-failure'),
    ).toBe(false);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'chat:spaces/placeholder-messages/triage-failure',
        outcome: 'failed',
        reason: 'triage failed',
      },
    ]);
  });
});
