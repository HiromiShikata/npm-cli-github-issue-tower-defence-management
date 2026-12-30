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
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const chatMessage = (overrides: Partial<InboundMessage>): InboundMessage => ({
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

const run = (args: {
  messages: InboundMessage[];
  ownerSenderIds?: readonly string[];
  recordAnswerError?: Error;
  withThreadAnswers?: boolean;
  alreadyProcessed?: string[];
}) => {
  const processed = new Set<string>(args.alreadyProcessed ?? []);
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
  const triageRepository: InboundTriageRepository = {
    runTriage: withDistinctiveNameExtraction(triage),
  };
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
  const useCase = new ProcessInboundMessagesUseCase({
    triageRepository,
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
    ...(args.withThreadAnswers === false ? {} : { threadAnswerRepository }),
  });
  return useCase
    .execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: args.messages,
      reserveNewTask: () => true,
      ...(args.ownerSenderIds === undefined
        ? {}
        : { ownerSenderIds: args.ownerSenderIds }),
    })
    .then((result) => ({
      outcomes: result.outcomes,
      triage,
      recordAnswer,
      processed,
    }));
};

describe('ProcessInboundMessagesUseCase thread answer tracking', () => {
  it('records an owner-sent message as the thread answer and still triages it as today', async () => {
    const { outcomes, triage, recordAnswer, processed } = await run({
      messages: [chatMessage({ senderAddress: 'users/123' })],
      ownerSenderIds: ['users/123'],
    });
    expect(recordAnswer).toHaveBeenCalledWith({
      threadKey: 'spaces/A/threads/T1',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
    expect(triage).toHaveBeenCalledTimes(1);
    expect(outcomes).toEqual([
      { messageKey: 'chat:spaces/A/messages/M1', outcome: 'ignored' },
    ]);
    expect([...processed]).toEqual(['chat:spaces/A/messages/M1']);
  });

  it('records a mailbox-sent message as the thread answer and still skips it without triage', async () => {
    const { outcomes, triage, recordAnswer, processed } = await run({
      messages: [
        chatMessage({ senderAddress: 'users/MAILBOX', isSentByMailbox: true }),
      ],
      ownerSenderIds: ['users/123'],
    });
    expect(recordAnswer).toHaveBeenCalledWith({
      threadKey: 'spaces/A/threads/T1',
      answeredAtIso: '2026-12-18T10:00:00Z',
    });
    expect(triage).not.toHaveBeenCalled();
    expect(outcomes).toEqual([
      {
        messageKey: 'chat:spaces/A/messages/M1',
        outcome: 'skipped',
        reason: 'sentByMailbox',
      },
    ]);
    expect([...processed]).toEqual(['chat:spaces/A/messages/M1']);
  });

  it.each([
    [
      'mailbox-sent message',
      { senderAddress: 'users/MAILBOX', isSentByMailbox: true },
      ['users/123'],
      true,
    ],
    [
      'mailbox-sent message with no owner sender ids configured',
      { senderAddress: 'users/MAILBOX', isSentByMailbox: true },
      [],
      false,
    ],
    ['owner sender id', { senderAddress: 'users/123' }, ['users/123'], true],
    [
      'sender that is not an owner sender id',
      { senderAddress: 'users/999' },
      ['users/123'],
      false,
    ],
    [
      'owner-looking sender with no owner sender ids configured',
      { senderAddress: 'users/123' },
      [],
      false,
    ],
  ])(
    'records the thread answer only for a %s: %p',
    async (_label, overrides, ownerSenderIds, expectedRecorded) => {
      const { recordAnswer } = await run({
        messages: [chatMessage(overrides)],
        ownerSenderIds,
      });
      expect(recordAnswer.mock.calls.length > 0).toBe(expectedRecorded);
    },
  );

  it('processes a non-owner message exactly as today and records nothing', async () => {
    const { outcomes, triage, recordAnswer } = await run({
      messages: [chatMessage({ senderAddress: 'users/999' })],
      ownerSenderIds: ['users/123'],
    });
    expect(recordAnswer).not.toHaveBeenCalled();
    expect(triage).toHaveBeenCalledTimes(1);
    expect(outcomes[0].outcome).toBe('ignored');
  });

  it('reports a failed answer record for that message and does not mark it processed', async () => {
    const { outcomes, triage, processed } = await run({
      messages: [chatMessage({ senderAddress: 'users/123' })],
      ownerSenderIds: ['users/123'],
      recordAnswerError: new Error('state write failed'),
    });
    expect(outcomes).toEqual([
      {
        messageKey: 'chat:spaces/A/messages/M1',
        outcome: 'failed',
        reason: 'state write failed',
      },
    ]);
    expect(triage).not.toHaveBeenCalled();
    expect(processed.has('chat:spaces/A/messages/M1')).toBe(false);
  });

  it('keeps today behaviour for an owner-sent message when no thread answer repository is configured', async () => {
    const { outcomes, recordAnswer } = await run({
      messages: [chatMessage({ senderAddress: 'users/123' })],
      ownerSenderIds: ['users/123'],
      withThreadAnswers: false,
    });
    expect(recordAnswer).not.toHaveBeenCalled();
    expect(outcomes).toEqual([
      { messageKey: 'chat:spaces/A/messages/M1', outcome: 'ignored' },
    ]);
  });
});
