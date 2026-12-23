import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type {
  InboundTriageRepository,
  InboundTriageRunResult,
} from './adapter-interfaces/InboundTriageRepository';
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

const inboundReply: InboundMessage = {
  messageId: 'message0000000003',
  channel: 'gmail',
  conversationId: 'thread0000000001',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-20T02:00:00Z',
  subject: 'Reply',
  body: 'Reply body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

const sentRecordTasks: CandidateTask[] = [
  {
    issueUrl: 'https://github.com/example/tasks/issues/1',
    title: 'Task A',
  },
  {
    issueUrl: 'https://github.com/example/tasks/issues/2',
    title: 'Task B',
  },
];

const conversationOnlySentRecordTask: CandidateTask = {
  issueUrl: 'https://github.com/example/tasks/issues/3',
  title: 'Task C',
};

it('records a reply on every task that sent or recorded the conversation 2.5 hours later', async () => {
  const searchOpenTasksMentioningSentMessages = jest.fn(
    async () => sentRecordTasks,
  );
  const searchOpenTasksMentioningConversationAfterSentMessages = jest.fn(
    async () => [sentRecordTasks[1], conversationOnlySentRecordTask],
  );
  const commentOnTask = jest.fn(
    async (_issueUrl: string, _body: string) => undefined,
  );
  const triage = jest.fn<
    Promise<InboundTriageRunResult>,
    [{ model: string; prompt: string }]
  >(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: inboundReply.messageId,
          category: 'record',
          candidateIssueUrl: null,
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages,
    searchOpenTasksMentioningConversationAfterSentMessages,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask: jest.fn(async () => sentRecordTasks[0]),
  };
  const triageRepository: InboundTriageRepository = { runTriage: triage };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: jest.fn(async () => undefined),
  };
  const sentMessagesOfThread = jest.fn(async () => [
    { sentMessageId: 'message0000000001', sentAtIso: '2026-12-20T00:00:00Z' },
    { sentMessageId: 'message0000000002', sentAtIso: '2026-12-20T01:00:00Z' },
  ]);

  await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread,
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inboundReply],
    reserveNewTask: () => true,
  });

  expect(sentMessagesOfThread).toHaveBeenCalledWith(
    inboundReply.conversationId,
  );
  expect(searchOpenTasksMentioningSentMessages).toHaveBeenCalledWith(
    project.taskRepository,
    [
      { sentMessageId: 'message0000000001', sentAtIso: '2026-12-20T00:00:00Z' },
      { sentMessageId: 'message0000000002', sentAtIso: '2026-12-20T01:00:00Z' },
    ],
  );
  expect(
    searchOpenTasksMentioningConversationAfterSentMessages,
  ).toHaveBeenCalledWith(project.taskRepository, inboundReply.conversationId, [
    { sentMessageId: 'message0000000001', sentAtIso: '2026-12-20T00:00:00Z' },
    { sentMessageId: 'message0000000002', sentAtIso: '2026-12-20T01:00:00Z' },
  ]);
  expect(commentOnTask).toHaveBeenCalledWith(
    sentRecordTasks[0].issueUrl,
    expect.any(String),
  );
  expect(commentOnTask).toHaveBeenCalledWith(
    sentRecordTasks[1].issueUrl,
    expect.any(String),
  );
  expect(commentOnTask).toHaveBeenCalledWith(
    conversationOnlySentRecordTask.issueUrl,
    expect.any(String),
  );
  expect(commentOnTask).toHaveBeenCalledTimes(3);
  expect(commentOnTask.mock.calls.map(([issueUrl]) => issueUrl)).toEqual([
    sentRecordTasks[0].issueUrl,
    sentRecordTasks[1].issueUrl,
    conversationOnlySentRecordTask.issueUrl,
  ]);
});
