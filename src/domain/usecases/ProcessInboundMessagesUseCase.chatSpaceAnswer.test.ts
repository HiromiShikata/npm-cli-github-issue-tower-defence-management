import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';
import type { InboundMessageOutcome } from './ProcessInboundMessagesUseCase';

import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { withDistinctiveNameExtraction } from './inboundTriageTestHelper';
import { inboundCounterpartyKeyRulesTestFixture } from '../services/inboundMessage/inboundCounterpartyKeyRules.testFixture';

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

const gmailMessage = (overrides: Partial<ChatMessage>): ChatMessage =>
  chatMessage({
    channel: 'gmail',
    conversationId: 'gmail-thread-1',
    senderAddress: 'person@company.example',
    senderDisplayName: null,
    ...overrides,
  });

const harness = (args: {
  messages: ChatMessage[];
  ownerSenderIds?: readonly string[];
  spaceLookup?: (spaceName: string) => Promise<boolean>;
  withChatSpaceRepository?: boolean;
  recordAnswerError?: Error;
  trustedCounterpartyOwnerUrl?: string;
  processedMarkError?: Error;
  commentOnTaskError?: Error | (() => Error | undefined);
  onCommentOnTask?: () => void;
  createTaskError?: Error | (() => Error | undefined);
  onBeforeProcessedMark?: (
    messageKey: string,
    outcomes: readonly InboundMessageOutcome[],
  ) => void | Promise<void>;
  candidateFailureSearchText?: string;
  triageCategory?: 'ignore' | 'action';
  triageCategoryOf?: (message: ChatMessage) => 'ignore' | 'action';
  triageError?: Error | (() => Error | undefined);
  triageRawText?: string | (() => string);
  candidateIssueUrl?: string;
  reserveNewTask?: () => boolean;
}) => {
  const processed = new Set<string>();
  const recorded: InboundThreadAnswer[] = [];
  const triageRawTextOf = () =>
    typeof args.triageRawText === 'function'
      ? args.triageRawText()
      : (args.triageRawText ??
        JSON.stringify({
          judgements: args.messages.map((message) =>
            (args.triageCategoryOf?.(message) ?? args.triageCategory) ===
            'action'
              ? {
                  messageId: message.messageId,
                  category: 'action',
                  candidateIssueUrl: args.candidateIssueUrl ?? 'new',
                }
              : { messageId: message.messageId, category: 'ignore' },
          ),
        }));
  const triage = jest.fn(async () => {
    const triageError =
      typeof args.triageError === 'function'
        ? args.triageError()
        : args.triageError;
    if (triageError) throw triageError;
    return {
      rawText: triageRawTextOf(),
      inputTokens: 1,
      outputTokens: 1,
    };
  });
  const searchOpenTasksMentioning = jest.fn(
    async (
      _repository: { taskRepository: string; projectUrl: string },
      searchText: string,
    ) => {
      if (searchText === args.candidateFailureSearchText)
        throw new Error('candidate search unavailable');
      if (args.candidateIssueUrl !== undefined)
        return [{ issueUrl: args.candidateIssueUrl, title: 'Existing task' }];
      return [];
    },
  );
  const searchOpenTasksRecordingConversation = jest.fn(async () =>
    args.candidateIssueUrl === undefined
      ? []
      : [{ issueUrl: args.candidateIssueUrl, title: 'Existing task' }],
  );
  const commentOnTask = jest.fn(async () => {
    args.onCommentOnTask?.();
    const commentError =
      typeof args.commentOnTaskError === 'function'
        ? args.commentOnTaskError()
        : args.commentOnTaskError;
    if (commentError) throw commentError;
  });
  const createTask = jest.fn(async () => {
    const createTaskError =
      typeof args.createTaskError === 'function'
        ? args.createTaskError()
        : args.createTaskError;
    if (createTaskError) throw createTaskError;
    return {
      issueUrl: 'https://github.com/o/r/issues/9',
      title: 'new',
    };
  });
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning,
    searchOpenTasksRecordingConversation,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask,
  };
  const triageRepository: InboundTriageRepository = {
    runTriage: withDistinctiveNameExtraction(triage),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => processed.has(key),
    markProcessed: async (keys) => {
      if (args.processedMarkError) throw args.processedMarkError;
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
  const trustedUrl = args.trustedCounterpartyOwnerUrl;
  const searchOpenTasksRecordingCounterpartyKeys = jest.fn(async () => [
    {
      issueUrl: trustedUrl ?? 'https://github.com/example/tasks/issues/7',
      title: 'Example counterparty task',
      recordedCounterpartyKeys: [
        {
          key: {
            kind: 'emailDomain' as const,
            value: 'company.example',
          },
          recordedAtIso: '2026-12-18T09:00:00Z',
          recipientAddress: 'person@company.example',
        },
      ],
      replies: [],
    },
  ]);
  const dependencies = {
    triageRepository,
    taskRepository,
    counterpartyKeyRules: inboundCounterpartyKeyRulesTestFixture,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    threadAnswerRepository,
    ...(trustedUrl === undefined
      ? {}
      : {
          taskRepository: {
            ...taskRepository,
            searchOpenTasksRecordingCounterpartyKeys,
          },
        }),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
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
        reserveNewTask: args.reserveNewTask ?? (() => true),
        ownerSenderIds: args.ownerSenderIds ?? ['users/123'],
        onBeforeProcessedMark: args.onBeforeProcessedMark,
      }),
    triage,
    recordAnswer,
    isDirectMessageSpace,
    searchOpenTasksMentioning,
    searchOpenTasksRecordingConversation,
    searchOpenTasksRecordingCounterpartyKeys,
    taskRepository,
    commentOnTask,
    createTask,
    processed,
  };
};

describe('ProcessInboundMessagesUseCase owner reply keyed by chat space', () => {
  it('leaves a rate-limited owner reply unprocessed so a later cycle retries it', async () => {
    const h = harness({
      messages: [
        chatMessage({ senderAddress: 'users/123', chatSpaceName: 'spaces/A' }),
      ],
      spaceLookup: async () => {
        throw Object.assign(new Error('HTTP 403'), {
          retryable: false,
          status: 403,
          spaceName: 'spaces/A',
        });
      },
      triageCategory: 'action',
      reserveNewTask: () => false,
    });
    const result = await h.execute();
    expect(result.outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ outcome: 'rateLimited' }),
      ]),
    );
    expect([...h.processed]).toEqual([]);
  });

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

  it.each([401, 403])(
    'records the thread-key answer, processes the message, and runs triage after a chat space lookup HTTP %s failure',
    async (status) => {
      const h = harness({
        messages: [
          chatMessage({
            senderAddress: 'users/123',
            chatSpaceName: 'spaces/A',
          }),
        ],
        spaceLookup: async () => {
          throw Object.assign(new Error(`HTTP ${status}`), {
            retryable: false,
            status,
            spaceName: 'spaces/A',
          });
        },
      });

      const { outcomes } = await h.execute();

      expect(outcomes).toEqual([
        { messageKey: 'chat:spaces/A/messages/M1', outcome: 'ignored' },
      ]);
      expect(h.recordAnswer).toHaveBeenCalledWith({
        threadKey: 'spaces/A/threads/T1',
        answeredAtIso: '2026-12-18T10:00:00Z',
      });
      expect(h.triage).toHaveBeenCalledTimes(1);
      expect(h.processed.has('chat:spaces/A/messages/M1')).toBe(true);
    },
  );

  it.each([
    { name: 'HTTP 408', status: 408, code: undefined },
    { name: 'HTTP 429', status: 429, code: undefined },
    { name: 'HTTP 500', status: 500, code: undefined },
    { name: 'HTTP 503', status: 503, code: undefined },
    { name: 'ECONNRESET', status: null, code: 'ECONNRESET' },
    { name: 'ESOCKETTIMEDOUT', status: null, code: 'ESOCKETTIMEDOUT' },
  ])(
    'does not record, process, triage, or act on a transient $name owner reply, then records it after a successful retry',
    async ({ status, code }) => {
      const spaceLookup = jest
        .fn<Promise<boolean>, [string]>()
        .mockRejectedValueOnce(
          Object.assign(new Error(`lookup ${status ?? code}`), {
            retryable: true,
            status,
            code,
            spaceName: 'spaces/A',
          }),
        )
        .mockResolvedValueOnce(true);
      const h = harness({
        messages: [
          chatMessage({
            senderAddress: 'users/123',
            chatSpaceName: 'spaces/A',
          }),
        ],
        spaceLookup,
      });

      await h.execute();

      expect(h.recordAnswer).not.toHaveBeenCalled();
      expect(h.triage).not.toHaveBeenCalled();
      expect(h.searchOpenTasksMentioning).not.toHaveBeenCalled();
      expect(h.searchOpenTasksRecordingConversation).not.toHaveBeenCalled();
      expect(h.processed.has('chat:spaces/A/messages/M1')).toBe(false);

      await h.execute();

      expect(h.recordAnswer).toHaveBeenCalledWith({
        threadKey: 'directMessageSpace:spaces/A',
        answeredAtIso: '2026-12-18T10:00:00Z',
      });
      expect(h.processed.has('chat:spaces/A/messages/M1')).toBe(true);
    },
  );

  it('records and processes a later owner answer after an earlier non-auth triage failure', async () => {
    const first = chatMessage({
      messageId: 'spaces/A/messages/M1',
      senderAddress: 'users/failing',
      senderDisplayName: 'Failing Person',
      chatSpaceName: 'spaces/A',
    });
    const second = chatMessage({
      messageId: 'spaces/B/messages/M2',
      conversationId: 'spaces/B/threads/T1',
      senderAddress: 'users/123',
      chatSpaceName: 'spaces/B',
    });
    const h = harness({
      messages: [first, second],
      candidateFailureSearchText: 'Failing Person',
      spaceLookup: async (spaceName) => {
        if (spaceName === 'spaces/B')
          throw Object.assign(new Error('HTTP 403'), {
            retryable: false,
            status: 403,
            spaceName,
          });
        return false;
      },
    });

    const { outcomes } = await h.execute();

    expect(outcomes).toEqual([
      {
        messageKey: 'chat:spaces/A/messages/M1',
        outcome: 'failed',
        reason: 'candidate search unavailable',
      },
      {
        messageKey: 'chat:spaces/B/messages/M2',
        outcome: 'ignored',
      },
    ]);
    expect(h.recordAnswer).toHaveBeenCalledWith({
      threadKey: 'spaces/B/threads/T1',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
    expect(h.triage).toHaveBeenCalledTimes(1);
    expect(h.processed.has('chat:spaces/B/messages/M2')).toBe(true);
    expect(h.processed.has('chat:spaces/A/messages/M1')).toBe(false);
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

  it('saves a trusted-counterparty message after its comment and before the next comment', async () => {
    const first = gmailMessage({ messageId: 'FIRST' });
    const second = gmailMessage({ messageId: 'SECOND' });
    const events: string[] = [];
    const h = harness({
      messages: [first, second],
      trustedCounterpartyOwnerUrl: 'https://github.com/example/tasks/issues/7',
      onCommentOnTask: () => events.push('comment'),
      onBeforeProcessedMark: async (messageKey) => {
        events.push(`mark:${messageKey}`);
      },
    });

    await h.execute();

    expect(h.searchOpenTasksRecordingCounterpartyKeys).toHaveBeenCalled();
    expect(h.commentOnTask).toHaveBeenCalledTimes(2);
    expect(events).toEqual([
      'comment',
      'mark:gmail:FIRST',
      'comment',
      'mark:gmail:SECOND',
    ]);
    expect(h.processed.has('gmail:FIRST')).toBe(true);
    expect(h.processed.has('gmail:SECOND')).toBe(true);
  });

  it('saves a trusted-counterparty message before a later cutoff', async () => {
    const answer = gmailMessage({ messageId: 'ANSWER' });
    const h = harness({
      messages: [
        answer,
        gmailMessage({
          messageId: 'LATER',
          senderAddress: 'person@other.example',
        }),
      ],
      trustedCounterpartyOwnerUrl: 'https://github.com/example/tasks/issues/8',
      onBeforeProcessedMark: async (messageKey) => {
        if (messageKey.endsWith('LATER')) {
          throw new Error('simulated later cutoff');
        }
      },
    });

    await expect(h.execute()).rejects.toThrow('simulated later cutoff');
    await expect(h.execute()).rejects.toThrow('simulated later cutoff');

    expect(h.commentOnTask).toHaveBeenCalledTimes(1);
    expect(h.processed.has('gmail:ANSWER')).toBe(true);
  });

  it('does not repost an owner reply after a later batch cutoff', async () => {
    const ownerReply = chatMessage({
      messageId: 'OWNER_REPLY',
      senderAddress: 'users/123',
      chatSpaceName: 'spaces/A',
    });
    const laterMessage = gmailMessage({
      messageId: 'LATER',
      sentAtIso: '2026-12-18T11:00:00Z',
    });
    let ownerOutcome: string | undefined;
    const h = harness({
      messages: [ownerReply, laterMessage],
      spaceLookup: async () => false,
      triageCategoryOf: (message) =>
        message.messageId === ownerReply.messageId ? 'action' : 'ignore',
      onBeforeProcessedMark: async (messageKey, outcomes) => {
        const ownerResult = outcomes.find(
          ({ messageKey: outcomeMessageKey }) =>
            outcomeMessageKey === 'chat:OWNER_REPLY',
        );
        if (ownerResult !== undefined) ownerOutcome = ownerResult.outcome;
        if (messageKey === 'gmail:LATER') {
          throw new Error('simulated later cutoff');
        }
      },
    });

    await expect(h.execute()).rejects.toThrow('simulated later cutoff');

    expect(ownerOutcome).toBe('taskCreated');
    expect(h.createTask).toHaveBeenCalledTimes(1);
    const body: unknown = expect.any(String);
    expect(h.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ body }),
    );
    expect(h.recordAnswer).toHaveBeenCalledWith({
      threadKey: 'spaces/A/threads/T1',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
    expect(h.processed.has('chat:OWNER_REPLY')).toBe(true);

    await expect(h.execute()).rejects.toThrow('simulated later cutoff');

    expect(h.createTask).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'task creation fails',
      createTaskError: (() => {
        let attempts = 0;
        return () =>
          attempts++ === 0 ? new Error('create task failed') : undefined;
      })(),
      triageError: undefined,
      expectedCreateTasks: 2,
    },
    {
      name: 'triage rejects before task creation',
      createTaskError: undefined,
      triageError: (() => {
        let attempts = 0;
        return () =>
          attempts++ === 0 ? new Error('triage failed') : undefined;
      })(),
      expectedCreateTasks: 1,
    },
  ])(
    'does not mark an owner thread reply processed when $name, then retries it',
    async ({ createTaskError, triageError, expectedCreateTasks }) => {
      const ownerReply = chatMessage({
        messageId: 'OWNER_REPLY',
        senderAddress: 'users/123',
        chatSpaceName: 'spaces/A',
      });
      const messageKey = 'chat:OWNER_REPLY';
      const h = harness({
        messages: [
          ownerReply,
          gmailMessage({
            messageId: 'OTHER_MESSAGE',
            sentAtIso: '2026-12-18T11:00:00Z',
          }),
        ],
        spaceLookup: async () => false,
        triageCategoryOf: (message) =>
          message.messageId === ownerReply.messageId ? 'action' : 'ignore',
        createTaskError,
        triageError,
      });

      await h.execute();

      expect(h.recordAnswer).toHaveBeenCalledTimes(1);
      expect(h.processed.has(messageKey)).toBe(false);

      await h.execute();

      expect(h.createTask).toHaveBeenCalledTimes(expectedCreateTasks);
    },
  );

  it('leaves an unjudged owner thread reply unprocessed and triages it again on the next run', async () => {
    let triageAttempts = 0;
    const h = harness({
      messages: [
        chatMessage({
          messageId: 'UNJUDGED_OWNER_REPLY',
          senderAddress: 'users/123',
          chatSpaceName: 'spaces/A',
        }),
        gmailMessage({
          messageId: 'OTHER_MESSAGE',
          sentAtIso: '2026-12-18T11:00:00Z',
        }),
      ],
      spaceLookup: async () => false,
      triageRawText: () => {
        triageAttempts += 1;
        return triageAttempts <= 2
          ? JSON.stringify({ judgements: [] })
          : JSON.stringify({
              judgements: [
                {
                  messageId: 'UNJUDGED_OWNER_REPLY',
                  category: 'action',
                  candidateIssueUrl: 'new',
                },
                {
                  messageId: 'OTHER_MESSAGE',
                  category: 'ignore',
                },
              ],
            });
      },
    });

    await h.execute();

    const triageCallsAfterFirstRun = h.triage.mock.calls.length;
    expect(h.processed.has('chat:UNJUDGED_OWNER_REPLY')).toBe(false);

    await h.execute();

    expect(h.triage.mock.calls.length).toBeGreaterThan(
      triageCallsAfterFirstRun,
    );
    expect(h.createTask).toHaveBeenCalledTimes(1);
  });

  it('does not save a trusted-counterparty message when its comment fails, then saves it on retry', async () => {
    let commentAttempts = 0;
    const h = harness({
      messages: [gmailMessage({ messageId: 'M1' })],
      trustedCounterpartyOwnerUrl: 'https://github.com/example/tasks/issues/9',
      commentOnTaskError: () =>
        commentAttempts++ === 0 ? new Error('comment failed') : undefined,
    });

    await h.execute();
    await h.execute();

    expect(h.commentOnTask).toHaveBeenCalledTimes(2);
    expect(h.processed.has('gmail:M1')).toBe(true);
  });

  it('rejects when saving a trusted-counterparty message fails', async () => {
    const h = harness({
      messages: [gmailMessage({ messageId: 'M1' })],
      trustedCounterpartyOwnerUrl: 'https://github.com/example/tasks/issues/10',
      processedMarkError: new Error('processed mark failed'),
    });

    await expect(h.execute()).rejects.toThrow('processed mark failed');
  });

  it('leaves a failed thread-answer record unprocessed', async () => {
    const h = harness({
      messages: [
        chatMessage({
          senderAddress: 'users/owner',
          chatSpaceName: 'spaces/A',
        }),
      ],
      ownerSenderIds: ['users/owner'],
      spaceLookup: async () => {
        throw Object.assign(new Error('HTTP 403'), {
          retryable: false,
          status: 403,
          spaceName: 'spaces/A',
        });
      },
      recordAnswerError: new Error('thread answer write failed'),
    });

    await expect(h.execute()).resolves.toEqual({
      outcomes: [
        {
          messageKey: 'chat:spaces/A/messages/M1',
          outcome: 'failed',
          reason: 'thread answer write failed',
        },
      ],
      triageUsages: [],
    });
    expect(h.processed.has('chat:spaces/A/messages/M1')).toBe(false);
  });
});
