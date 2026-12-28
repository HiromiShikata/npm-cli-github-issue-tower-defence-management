import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type {
  InboundTaskRepository,
  InboundTaskSearchScope,
} from './adapter-interfaces/InboundTaskRepository';
import type {
  InboundTriageRepository,
  InboundTriageRunResult,
} from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example/projects/1',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const inboundReply: InboundMessage = {
  messageId: 'message0000000003',
  channel: 'gmail',
  conversationId: 'thread0000000001',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-24T08:00:00Z',
  subject: 'Reply',
  body: 'Reply body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

const sentRecordTask: CandidateTask = {
  issueUrl: 'https://github.com/example/tasks/issues/1',
  title: 'Task recording a sent message',
};

const makeProcessedStateRepository = (): InboundProcessedStateRepository => ({
  isProcessed: async () => false,
  markProcessed: jest.fn(async () => undefined),
});

const makeTriageRepository = (candidateIssueUrl: string | null) => {
  const runTriage = jest.fn<
    Promise<InboundTriageRunResult>,
    [{ model: string; prompt: string }]
  >(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: inboundReply.messageId,
          category: 'record',
          candidateIssueUrl,
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  return {
    repository: { runTriage } satisfies InboundTriageRepository,
    runTriage,
  };
};

const makeTaskRepository = (
  searchOpenTasksMentioningSentMessages: InboundTaskRepository['searchOpenTasksMentioningSentMessages'],
  searchOpenTasksMentioningConversationAfterSentMessages: InboundTaskRepository['searchOpenTasksMentioningConversationAfterSentMessages'],
  commentOnTask: InboundTaskRepository['commentOnTask'],
): InboundTaskRepository => ({
  searchOpenTasksMentioning: jest.fn(async () => []),
  searchOpenTasksRecordingConversation: jest.fn(async () => []),
  searchOpenTasksMentioningSentMessages,
  searchOpenTasksMentioningConversationAfterSentMessages,
  findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
  commentOnTask,
  createTask: jest.fn(async () => sentRecordTask),
});

test('does not add sent-record candidates when the inbound thread has no sent message', async () => {
  const searchOpenTasksMentioningSentMessages = jest.fn(
    async (_scope: InboundTaskSearchScope, sentMessages: unknown[]) =>
      sentMessages.length === 0 ? [] : [sentRecordTask],
  );
  const searchOpenTasksMentioningConversationAfterSentMessages = jest.fn(
    async () => [],
  );
  const commentOnTask = jest.fn(
    async (_issueUrl: string, _body: string) => undefined,
  );
  const triage = makeTriageRepository(null);
  const taskRepository = makeTaskRepository(
    searchOpenTasksMentioningSentMessages,
    searchOpenTasksMentioningConversationAfterSentMessages,
    commentOnTask,
  );

  await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository: triage.repository,
    processedStateRepository: makeProcessedStateRepository(),
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: jest.fn(async () => []),
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inboundReply],
    reserveNewTask: () => true,
  });

  expect(searchOpenTasksMentioningSentMessages).toHaveBeenCalledWith(
    project,
    [],
  );
});

test('includes an open task recorded for a non-root sent message in inbound candidates', async () => {
  const searchOpenTasksMentioningSentMessages = jest.fn(async () => [
    sentRecordTask,
  ]);
  const searchOpenTasksMentioningConversationAfterSentMessages = jest.fn(
    async () => [],
  );
  const commentOnTask = jest.fn(
    async (_issueUrl: string, _body: string) => undefined,
  );
  const triage = makeTriageRepository(sentRecordTask.issueUrl);
  const taskRepository = makeTaskRepository(
    searchOpenTasksMentioningSentMessages,
    searchOpenTasksMentioningConversationAfterSentMessages,
    commentOnTask,
  );
  const sentMessage = {
    sentMessageId: 'non-root-sent-message',
    sentAtIso: '2026-12-24T07:18:51Z',
    recipientAddresses: ['sender@example.com'],
  };

  await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository: triage.repository,
    processedStateRepository: makeProcessedStateRepository(),
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: jest.fn(async () => [sentMessage]),
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inboundReply],
    reserveNewTask: () => true,
  });

  expect(searchOpenTasksMentioningSentMessages).toHaveBeenCalledWith(project, [
    sentMessage,
  ]);
  expect(triage.runTriage.mock.calls[0]?.[0].prompt).toContain(
    sentRecordTask.issueUrl,
  );
  expect(commentOnTask).toHaveBeenCalledWith(
    sentRecordTask.issueUrl,
    expect.any(String),
  );
});

describe('recipient-recorded send owner routing', () => {
  const recipientOwnerTask: CandidateTask = {
    issueUrl: 'https://github.com/example/tasks/issues/10',
    title: 'Task that recorded the send by recipient and time',
    recipientRecordedSentMessageIds: ['non-root-sent-message'],
  };
  const otherRecipientOwnerTask: CandidateTask = {
    issueUrl: 'https://github.com/example/tasks/issues/11',
    title: 'Task that recorded another send by recipient and time',
    recipientRecordedSentMessageIds: ['other-sent-message'],
  };
  const sentMessage = {
    sentMessageId: 'non-root-sent-message',
    sentAtIso: '2026-12-24T07:18:51Z',
    recipientAddresses: ['sender@example.com'],
  };
  const otherSentMessage = {
    sentMessageId: 'other-sent-message',
    sentAtIso: '2026-12-23T07:18:51Z',
    recipientAddresses: ['sender@example.com'],
  };

  it('routes the reply to the single recipient-recorded owner without the triage choosing it', async () => {
    const commentOnTask = jest.fn(
      async (_issueUrl: string, _body: string) => undefined,
    );
    const triage = makeTriageRepository(null);
    const taskRepository = makeTaskRepository(
      jest.fn(async () => [recipientOwnerTask]),
      jest.fn(async () => []),
      commentOnTask,
    );

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository,
      triageRepository: triage.repository,
      processedStateRepository: makeProcessedStateRepository(),
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => [sentMessage]),
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [inboundReply],
      reserveNewTask: () => true,
    });

    expect(commentOnTask).toHaveBeenCalledWith(
      recipientOwnerTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toEqual([
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: recipientOwnerTask.issueUrl,
      }),
    ]);
  });

  it('does not route deterministically when two tasks each own a different send in the thread', async () => {
    const commentOnTask = jest.fn(
      async (_issueUrl: string, _body: string) => undefined,
    );
    const triage = makeTriageRepository(null);
    const taskRepository = makeTaskRepository(
      jest.fn(async () => [recipientOwnerTask, otherRecipientOwnerTask]),
      jest.fn(async () => []),
      commentOnTask,
    );

    await new ProcessInboundMessagesUseCase({
      taskRepository,
      triageRepository: triage.repository,
      processedStateRepository: makeProcessedStateRepository(),
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => [
        sentMessage,
        otherSentMessage,
      ]),
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [inboundReply],
      reserveNewTask: () => true,
    });

    const prompt = triage.runTriage.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).toContain(recipientOwnerTask.issueUrl);
    expect(prompt).toContain(otherRecipientOwnerTask.issueUrl);
  });
});
