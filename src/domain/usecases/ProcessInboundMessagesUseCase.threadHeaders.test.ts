import type {
  CandidateTask,
  InboundMessage,
  InboundThreadHeaders,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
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

const threadTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/1',
  title: 'thread task',
  body: 'Talk room ID: 12345678',
};

const messageWith = (
  overrides: Partial<InboundMessage> & {
    threadHeaders?: InboundThreadHeaders;
  },
): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'thread-m1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-22T01:02:03Z',
  subject: 'New message',
  body: 'Synthetic body',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

const run = (
  task: CandidateTask,
  message: InboundMessage,
  judgement: {
    category: 'action' | 'record';
    candidateIssueUrl: string | null;
  },
  sentRecordTasks: CandidateTask[] = [],
) => {
  const comment = jest.fn(async (_url: string, _body: string) => undefined);
  const issueStatusRepository: InboundIssueStatusRepository = {
    readIssueStatus: jest.fn(async () => ({
      status: 'Todo by human',
      isClosed: false,
    })),
    updateIssueStatus: jest.fn(async () => undefined),
  };
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => [task]),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => sentRecordTasks),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask: jest.fn(async () => ({
      issueUrl: 'https://github.com/o/r/issues/9',
      title: 'created',
    })),
  };
  const useCase = new ProcessInboundMessagesUseCase({
    sentMessagesOfThread: jest.fn(async () => [
      { sentMessageId: 'sent-1', sentAtIso: '2026-12-21T00:00:00Z' },
    ]),
    triageRepository: {
      runTriage: async () => ({
        rawText: JSON.stringify({
          judgements: [{ messageId: 'm1', ...judgement }],
        }),
        inputTokens: 1,
        outputTokens: 1,
      }),
    },
    taskRepository,
    processedStateRepository: {
      isProcessed: async () => false,
      markProcessed: async () => undefined,
    },
    threadIdOfRfcMessageId: jest.fn(async () => null),
    issueStatusRepository,
  });
  return useCase
    .execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message],
      reserveNewTask: () => true,
    })
    .then((result) => ({ outcomes: result.outcomes, comment }));
};

const threadWoken = {
  outcome: 'threadMatchedWoken',
  issueUrl: threadTask.issueUrl,
};

describe('ProcessInboundMessagesUseCase thread routing by thread-reply headers', () => {
  it('does not wake the thread task for a message with no reply header and no matching identifier', async () => {
    const { outcomes, comment } = await run(
      threadTask,
      messageWith({
        body: 'Login code 135790',
        threadHeaders: 'noReplyHeader',
      }),
      { category: 'record', candidateIssueUrl: null },
    );
    expect(comment).not.toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.anything(),
    );
    expect(outcomes[0]).not.toEqual(expect.objectContaining(threadWoken));
  });

  it('wakes the identifier-matched task for a message with no reply header and a matching identifier', async () => {
    const { outcomes, comment } = await run(
      threadTask,
      messageWith({
        body: 'Talk room ID: 12345678',
        threadHeaders: 'noReplyHeader',
      }),
      { category: 'action', candidateIssueUrl: threadTask.issueUrl },
    );
    expect(comment).toHaveBeenCalledTimes(1);
    expect(outcomes[0]).toEqual(expect.objectContaining(threadWoken));
  });

  it('keeps thread routing for a message with a reply header', async () => {
    const { outcomes, comment } = await run(
      threadTask,
      messageWith({ body: 'Login code 135790', threadHeaders: 'replyHeader' }),
      { category: 'action', candidateIssueUrl: threadTask.issueUrl },
    );
    expect(comment).toHaveBeenCalledTimes(1);
    expect(outcomes[0]).toEqual(expect.objectContaining(threadWoken));
  });

  it('keeps thread routing when the header state is unknown', async () => {
    const { outcomes, comment } = await run(
      threadTask,
      messageWith({ body: 'Login code 135790' }),
      { category: 'action', candidateIssueUrl: threadTask.issueUrl },
    );
    expect(comment).toHaveBeenCalledTimes(1);
    expect(outcomes[0]).toEqual(expect.objectContaining(threadWoken));
  });

  it('wakes the thread task whose title holds the subject tracker key', async () => {
    const keyedTask: CandidateTask = {
      ...threadTask,
      title: 'HR_AUDIT-49 request',
    };
    const { outcomes, comment } = await run(
      keyedTask,
      messageWith({
        subject: '[HR_AUDIT-49] Request',
        body: 'Login code 135790',
        threadHeaders: 'noReplyHeader',
      }),
      { category: 'action', candidateIssueUrl: keyedTask.issueUrl },
    );
    expect(comment).toHaveBeenCalledTimes(1);
    expect(outcomes[0]).toEqual(
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: keyedTask.issueUrl,
      }),
    );
  });

  it('does not wake a thread task that lacks the subject tracker key', async () => {
    const { outcomes, comment } = await run(
      threadTask,
      messageWith({
        subject: '[HR_AUDIT-49] Request',
        body: 'Login code 135790',
        threadHeaders: 'noReplyHeader',
      }),
      { category: 'record', candidateIssueUrl: null },
    );
    expect(comment).not.toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.anything(),
    );
    expect(outcomes[0]).not.toEqual(expect.objectContaining(threadWoken));
  });
});

describe('ProcessInboundMessagesUseCase no-reply-header routing, other candidate paths', () => {
  it('does not attach a no-header message with a subject tracker key to a thread task that lacks the key', async () => {
    const { comment } = await run(
      threadTask,
      messageWith({
        subject: '[ABC-1] Notice',
        body: 'Synthetic body',
        threadHeaders: 'noReplyHeader',
      }),
      { category: 'action', candidateIssueUrl: threadTask.issueUrl },
    );
    expect(comment).not.toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.anything(),
    );
  });

  it('does not attach a no-header delivery-failure notice to a thread task by thread alone', async () => {
    const { comment } = await run(
      threadTask,
      messageWith({
        senderAddress: 'mailer-daemon@example.com',
        subject: 'Delivery Status Notification (Failure)',
        body: 'Synthetic body',
        threadHeaders: 'noReplyHeader',
      }),
      { category: 'action', candidateIssueUrl: threadTask.issueUrl },
    );
    expect(comment).not.toHaveBeenCalledWith(
      threadTask.issueUrl,
      expect.anything(),
    );
  });

  it('does not attach a no-header message through a same-thread sent record that lacks its identifiers', async () => {
    const sentTask: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/2',
      title: 'sent task',
      body: 'Talk room ID: 99999999',
    };
    const { comment } = await run(
      threadTask,
      messageWith({
        body: 'Synthetic body',
        threadHeaders: 'noReplyHeader',
      }),
      { category: 'record', candidateIssueUrl: null },
      [sentTask],
    );
    expect(comment).not.toHaveBeenCalledWith(
      sentTask.issueUrl,
      expect.anything(),
    );
  });
});

describe('ProcessInboundMessagesUseCase no-reply-header thread match by recorded sender', () => {
  it('wakes a thread task only when its body records both the thread and the message sender', async () => {
    const cases: {
      name: string;
      taskBody: string;
      expectedWoken: boolean;
    }[] = [
      {
        name: 'records the same conversation and sender',
        taskBody:
          'Conversation id: thread-m1\nSender: sender@example.com\nSubject: New message',
        expectedWoken: true,
      },
      {
        name: 'records the same conversation for another sender',
        taskBody:
          'Conversation id: thread-m1\nSender: other@example.com\nSubject: New message',
        expectedWoken: false,
      },
      {
        name: 'records the same sender without the conversation',
        taskBody: 'Sender: sender@example.com\nSubject: New message',
        expectedWoken: false,
      },
      {
        name: 'records the conversation without a sender line',
        taskBody: 'Conversation id: thread-m1\nSubject: New message',
        expectedWoken: false,
      },
    ];
    const results: { name: string; woken: boolean }[] = [];
    for (const testCase of cases) {
      const recordingTask: CandidateTask = {
        issueUrl: threadTask.issueUrl,
        title: 'recording task',
        body: testCase.taskBody,
      };
      const { outcomes } = await run(
        recordingTask,
        messageWith({
          body: 'Login code 135790',
          threadHeaders: 'noReplyHeader',
        }),
        { category: 'action', candidateIssueUrl: recordingTask.issueUrl },
      );
      results.push({
        name: testCase.name,
        woken: outcomes.some(
          (outcome) =>
            outcome.outcome === threadWoken.outcome &&
            'issueUrl' in outcome &&
            outcome.issueUrl === threadWoken.issueUrl,
        ),
      });
    }
    expect(results).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        woken: testCase.expectedWoken,
      })),
    );
  });
});
