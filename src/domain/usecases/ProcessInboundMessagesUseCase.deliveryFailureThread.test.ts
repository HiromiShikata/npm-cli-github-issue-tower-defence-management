import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const task: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/1',
  title: 'Open task',
};

const message = (
  messageId: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: 'thread-notice-1',
  senderAddress: 'mailer-daemon@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'Delivery Status Notification (Failure)',
  body: 'Message-ID: <original@example.com>',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

const run = (
  overrides: {
    recordingSearch?: jest.Mock;
    threadIdOfRfcMessageId?: jest.Mock;
    triage?: jest.Mock;
  } = {},
) => {
  const processed = new Set<string>();
  const comment = jest.fn(async () => undefined);
  const createTask = jest.fn(async () => task);
  const recordingSearch =
    overrides.recordingSearch ?? jest.fn(async () => [task]);
  const threadIdOfRfcMessageId =
    overrides.threadIdOfRfcMessageId ?? jest.fn(async () => null);
  const triage =
    overrides.triage ??
    jest.fn(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: 'bounce-1',
            category: 'action',
            candidateIssueUrl: task.issueUrl,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
  const useCase = new ProcessInboundMessagesUseCase({
    triageRepository: {
      runTriage: triage,
    } satisfies InboundTriageRepository,
    taskRepository: {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: recordingSearch,
      searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
      taskRecordsConversation: jest.fn(async () => true),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: comment,
      createTask,
    } satisfies InboundTaskRepository,
    processedStateRepository: {
      isProcessed: async (key) => processed.has(key),
      markProcessed: jest.fn(async (keys: string[]) => {
        keys.forEach((key) => processed.add(key));
      }),
    } satisfies InboundProcessedStateRepository,
    sentMessagesOfThread: jest.fn(async () => []),
    threadIdOfRfcMessageId,
  });

  return {
    execute: (inboundMessage: InboundMessage) =>
      useCase.execute({
        project,
        triageModel: 'claude-haiku-5-5',
        criteriaText: 'criteria',
        messages: [inboundMessage],
        reserveNewTask: () => true,
      }),
    executeMessages: (
      inboundMessages: InboundMessage[],
      onBeforeProcessedMark: (messageKey: string) => Promise<void>,
    ) =>
      useCase.execute({
        project,
        triageModel: 'claude-haiku-5-5',
        criteriaText: 'criteria',
        messages: inboundMessages,
        reserveNewTask: () => true,
        onBeforeProcessedMark,
      }),
    comment,
    createTask,
    recordingSearch,
    threadIdOfRfcMessageId,
  };
};

describe('ProcessInboundMessagesUseCase delivery-failure original thread lookup', () => {
  it('records a delivery failure on the task for the original Gmail thread', async () => {
    const recordingSearch = jest.fn(
      async (
        _repository: { taskRepository: string; projectUrl: string },
        text: string,
      ) => (text === 'thread-original-1' ? [task] : []),
    );
    const threadIdOfRfcMessageId = jest
      .fn()
      .mockResolvedValue('thread-original-1');
    const testRun = run({ recordingSearch, threadIdOfRfcMessageId });

    const result = await testRun.execute(message('bounce-1'));

    expect(threadIdOfRfcMessageId).toHaveBeenCalledWith('original@example.com');
    expect(recordingSearch).toHaveBeenCalledWith(project, 'thread-original-1');
    expect(testRun.comment).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(testRun.createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      expect.objectContaining({
        messageKey: 'gmail:bounce-1',
        issueUrl: task.issueUrl,
        createdTask: false,
      }),
    ]);
  });

  it('records an unjudged delivery failure on the task for the original Gmail thread', async () => {
    const recordingSearch = jest.fn(
      async (
        _repository: { taskRepository: string; projectUrl: string },
        text: string,
      ) => (text === 'thread-original-1' ? [task] : []),
    );
    const threadIdOfRfcMessageId = jest
      .fn()
      .mockResolvedValue('thread-original-1');
    const testRun = run({
      recordingSearch,
      threadIdOfRfcMessageId,
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({ judgements: [] }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await testRun.execute(message('bounce-unjudged-1'));

    expect(testRun.comment).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(testRun.createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:bounce-unjudged-1',
        outcome: 'threadMatchedWoken',
        issueUrl: task.issueUrl,
        createdTask: false,
      },
    ]);
  });

  it('saves a delivery-failure thread match before a later message cutoff', async () => {
    const testRun = run({
      threadIdOfRfcMessageId: jest.fn().mockResolvedValue('thread-original-1'),
    });
    const first = message('bounce-first');
    const later = message('bounce-later');

    await expect(
      testRun.executeMessages([first, later], async (messageKey) => {
        if (messageKey === 'gmail:bounce-later')
          throw new Error('simulated later cutoff');
      }),
    ).rejects.toThrow('simulated later cutoff');

    await testRun.execute(first);

    expect(testRun.comment).toHaveBeenCalledTimes(2);
  });

  it('does not look up an RFC Message-ID for a non-delivery-failure notice', async () => {
    const threadIdOfRfcMessageId = jest.fn(async () => {
      throw new Error('must not be called');
    });
    const testRun = run({
      threadIdOfRfcMessageId,
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [{ messageId: 'normal-1', category: 'ignore' }],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    await testRun.execute(
      message('normal-1', {
        senderAddress: 'sender@example.com',
        subject: 'Ordinary message',
      }),
    );

    expect(threadIdOfRfcMessageId).not.toHaveBeenCalled();
  });

  it('records a delivery failure using the Message-ID in original header text', async () => {
    const recordingSearch = jest.fn(
      async (
        _repository: { taskRepository: string; projectUrl: string },
        text: string,
      ) => (text === 'thread-original-1' ? [task] : []),
    );
    const threadIdOfRfcMessageId = jest
      .fn()
      .mockResolvedValue('thread-original-1');
    const testRun = run({
      recordingSearch,
      threadIdOfRfcMessageId,
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'bounce-original-header-1',
              category: 'action',
              candidateIssueUrl: task.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await testRun.execute(
      message('bounce-original-header-1', {
        conversationId: 'thread-notice-2',
        body: 'Delivery failed without a Message-ID line',
        originalHeaderText: 'Message-ID: <original@example.com>',
      }),
    );

    expect(threadIdOfRfcMessageId).toHaveBeenCalledWith('original@example.com');
    expect(recordingSearch).toHaveBeenCalledWith(project, 'thread-original-1');
    expect(testRun.comment).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(testRun.createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      expect.objectContaining({
        messageKey: 'gmail:bounce-original-header-1',
        issueUrl: task.issueUrl,
        createdTask: false,
      }),
    ]);
  });

  it('does not look up an RFC Message-ID for a rejected Message-ID token', async () => {
    const threadIdOfRfcMessageId = jest.fn(async () => {
      throw new Error('must not be called');
    });
    const testRun = run({ threadIdOfRfcMessageId });

    await testRun.execute(
      message('bounce-invalid-message-id', {
        body: 'Message-ID: <x OR from:y@example.com>',
      }),
    );

    expect(threadIdOfRfcMessageId).not.toHaveBeenCalled();
  });

  it('surfaces an RFC Message-ID lookup failure as a failed message outcome', async () => {
    const threadIdOfRfcMessageId = jest
      .fn()
      .mockRejectedValue(new Error('Gmail thread lookup failed'));
    const testRun = run({ threadIdOfRfcMessageId });

    const result = await testRun.execute(message('bounce-1'));

    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:bounce-1',
        outcome: 'failed',
        reason: 'Gmail thread lookup failed',
      },
    ]);
  });
});
