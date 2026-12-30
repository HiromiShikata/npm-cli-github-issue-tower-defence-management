import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import {
  inboundTriageRecordsOf,
  inboundWakePendingOf,
} from '../services/inboundMessage/inboundRecordsOf';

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
const fanoutTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/2',
  title: 'Sent record task',
};

const inboundMessage = (
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId: 'sent-thread-reply-1',
  channel: 'gmail',
  conversationId: 'thread-sent-1',
  senderAddress: 'external@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'Reply without headers',
  body: 'A body with no task identifier',
  labelIds: [],
  isSentByMailbox: false,
  threadHeaders: 'noReplyHeader',
  ...overrides,
});

const run = ({
  sentMessages,
  recordingTasks = [task],
  fanoutTasks = [],
}: {
  sentMessages: { sentMessageId: string; sentAtIso: string }[];
  recordingTasks?: CandidateTask[];
  fanoutTasks?: CandidateTask[];
}) => {
  const processed = new Set<string>();
  const comment = jest.fn(async () => undefined);
  const createTask = jest.fn(async () => task);
  const recordingSearch = jest.fn(async () => recordingTasks);
  const useCase = new ProcessInboundMessagesUseCase({
    triageRepository: {
      runTriage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'sent-thread-reply-1',
              category: 'record',
              candidateIssueUrl: null,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    } satisfies InboundTriageRepository,
    taskRepository: {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: recordingSearch,
      searchOpenTasksMentioningSentMessages: jest.fn(async () => fanoutTasks),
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
    sentMessagesOfThread: jest.fn(async () => sentMessages),
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  });

  return {
    execute: (message: InboundMessage) =>
      useCase.execute({
        project,
        triageModel: 'claude-haiku-5-5',
        criteriaText: 'criteria',
        messages: [message],
        reserveNewTask: () => true,
      }),
    executeMessages: (
      messages: InboundMessage[],
      onBeforeProcessedMark: (messageKey: string) => Promise<void>,
    ) =>
      useCase.execute({
        project,
        triageModel: 'claude-haiku-5-5',
        criteriaText: 'criteria',
        messages,
        reserveNewTask: () => true,
        onBeforeProcessedMark,
      }),
    comment,
    createTask,
    recordingSearch,
  };
};

describe('ProcessInboundMessagesUseCase sent-thread reply routing', () => {
  it('records a no-header external reply on the task for a thread containing a sent message', async () => {
    const testRun = run({
      sentMessages: [
        { sentMessageId: 'sent-1', sentAtIso: '2026-12-12T00:00:00Z' },
      ],
    });

    const result = await testRun.execute(inboundMessage());

    expect(testRun.recordingSearch).toHaveBeenCalledWith(
      project,
      'thread-sent-1',
    );
    expect(testRun.comment).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(testRun.createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:sent-thread-reply-1',
        outcome: 'threadMatchedWoken',
        issueUrl: task.issueUrl,
        createdTask: false,
      },
    ]);
  });

  it('does not create a triage action record for a sent-record fanout copy', async () => {
    const testRun = run({
      sentMessages: [
        { sentMessageId: 'sent-1', sentAtIso: '2026-12-12T00:00:00Z' },
      ],
      recordingTasks: [],
      fanoutTasks: [fanoutTask],
    });

    const message = inboundMessage();
    const result = await testRun.execute(message);

    expect(result.outcomes).toContainEqual({
      messageKey: 'gmail:sent-thread-reply-1',
      outcome: 'threadMatchedWoken',
      issueUrl: fanoutTask.issueUrl,
      createdTask: false,
      sentRecordFanout: true,
    });

    expect(
      inboundTriageRecordsOf({
        outcomes: result.outcomes,
        messages: [message],
        recordedAtIso: '2026-12-25T00:00:00Z',
      }).map((record) => [record.category, record.issueUrl]),
    ).toEqual([['ignore', null]]);
  });

  it('saves a sent-thread match before a later message cutoff', async () => {
    const testRun = run({
      sentMessages: [
        { sentMessageId: 'sent-1', sentAtIso: '2026-12-12T00:00:00Z' },
      ],
    });
    const first = inboundMessage({ messageId: 'sent-thread-first' });
    const later = inboundMessage({ messageId: 'sent-thread-later' });

    await expect(
      testRun.executeMessages([first, later], async (messageKey) => {
        if (messageKey === 'gmail:sent-thread-later')
          throw new Error('simulated later cutoff');
      }),
    ).rejects.toThrow('simulated later cutoff');

    await testRun.execute(first);

    expect(testRun.comment).toHaveBeenCalledTimes(2);
  });

  it('keeps a pending wake for a sent-record fanout copy', async () => {
    const testRun = run({
      sentMessages: [
        { sentMessageId: 'sent-1', sentAtIso: '2026-12-12T00:00:00Z' },
      ],
      recordingTasks: [],
      fanoutTasks: [fanoutTask],
    });

    const message = inboundMessage();
    const result = await testRun.execute(message);

    expect(result.outcomes).toContainEqual({
      messageKey: 'gmail:sent-thread-reply-1',
      outcome: 'threadMatchedWoken',
      issueUrl: fanoutTask.issueUrl,
      createdTask: false,
      sentRecordFanout: true,
    });

    expect(
      inboundWakePendingOf({
        outcomes: result.outcomes,
        messages: [message],
        recordedAtIso: '2026-12-25T00:00:00Z',
      }).map(({ issueUrl, reason }) => ({ issueUrl, reason })),
    ).toEqual([
      { issueUrl: fanoutTask.issueUrl, reason: 'threadMatchedWoken' },
    ]);
  });

  it('excludes auto-replies while preserving the no-sent-message outcome', async () => {
    const cases = [
      {
        name: 'auto-replied message in a sent thread',
        autoSubmitted: 'auto-replied',
        sentMessages: [
          { sentMessageId: 'sent-1', sentAtIso: '2026-12-12T00:00:00Z' },
        ],
      },
      {
        name: 'message in a thread without a sent message',
        autoSubmitted: undefined,
        sentMessages: [],
      },
    ];
    const runs = await Promise.all(
      cases.map(async ({ autoSubmitted, sentMessages }) => {
        const testRun = run({ sentMessages });
        const result = await testRun.execute(inboundMessage({ autoSubmitted }));
        return { result, testRun };
      }),
    );

    expect(runs[0].result.outcomes).toEqual(runs[1].result.outcomes);
    expect(runs[0].testRun.createTask).not.toHaveBeenCalled();
    expect(runs[1].testRun.createTask).not.toHaveBeenCalled();
    expect(runs[0].result.outcomes[0]).not.toEqual(
      expect.objectContaining({ outcome: 'threadMatchedWoken' }),
    );
  });

  it.each([
    {
      name: 'no Auto-Submitted header',
      autoSubmitted: undefined,
    },
    {
      name: 'Auto-Submitted no',
      autoSubmitted: 'no',
    },
  ])(
    '$name keeps the sent-thread reply rule active',
    async ({ autoSubmitted }) => {
      const testRun = run({
        sentMessages: [
          { sentMessageId: 'sent-1', sentAtIso: '2026-12-12T00:00:00Z' },
        ],
      });

      const result = await testRun.execute(inboundMessage({ autoSubmitted }));

      expect(testRun.comment).toHaveBeenCalledWith(
        task.issueUrl,
        expect.any(String),
      );
      expect(testRun.createTask).not.toHaveBeenCalled();
      expect(result.outcomes[0]).toEqual(
        expect.objectContaining({
          outcome: 'threadMatchedWoken',
          issueUrl: task.issueUrl,
          createdTask: false,
        }),
      );
    },
  );
});
