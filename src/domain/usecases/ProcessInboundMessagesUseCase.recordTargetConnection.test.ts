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
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const task = (issueNumber: string, title: string): CandidateTask => ({
  issueUrl: `https://github.com/example-owner/example-tasks/issues/${issueNumber}`,
  title,
});

const inboundMessage: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'sender@example.test',
  sentAtIso: '2026-12-22T18:05:00Z',
  subject: 'Inbound message',
  body: 'Message body\n注文番号 12345678',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

type RunOptions = {
  category: 'record' | 'ignore';
  candidateIssueUrl?: string | null;
  conversationTasks?: CandidateTask[];
  mentioningTasks?: CandidateTask[];
};

const runWith = async ({
  category,
  candidateIssueUrl,
  conversationTasks = [],
  mentioningTasks = [],
}: RunOptions) => {
  const search = jest.fn(
    async (_repository: string, term: string) =>
      term === '12345678' ? mentioningTasks : [],
  );
  const comment = jest.fn(async () => undefined);
  const triage = jest.fn(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: inboundMessage.messageId,
          category,
          ...(candidateIssueUrl === undefined
            ? {}
            : { candidateIssueUrl }),
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: search,
    searchOpenTasksRecordingConversation: jest.fn(
      async () => conversationTasks,
    ),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask: jest.fn(async () => task('199', 'Created task')),
  };
  const triageRepository: InboundTriageRepository = { runTriage: triage };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: jest.fn(async () => undefined),
  };
  const result = await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    sentMessagesOfThread: jest.fn(async () => []),
    threadIdOfRfcMessageId: jest.fn(async () => null),
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inboundMessage],
    reserveNewTask: () => true,
  });
  return { comment, result, search };
};

describe('ProcessInboundMessagesUseCase record target connection', () => {
  it.each([
    ['null', null],
    ['absent', undefined],
  ] as const)(
    'does not comment on an identifier-only task when ignore has a %s destination',
    async (_name, candidateIssueUrl) => {
      const identifierTask = task('101', 'Identifier task');

      const { comment, result, search } = await runWith({
        category: 'ignore',
        candidateIssueUrl,
        mentioningTasks: [identifierTask],
      });

      expect(search).toHaveBeenCalledWith(project.taskRepository, '12345678', {
        includeComments: true,
      });
      expect(comment).not.toHaveBeenCalled();
      expect(result.outcomes[0]?.outcome).toBe('ignored');
    },
  );

  it('records to the digest when record has no destination', async () => {
    const identifierTask = task('105', 'Identifier task');

    const { comment, result, search } = await runWith({
      category: 'record',
      candidateIssueUrl: null,
      mentioningTasks: [identifierTask],
    });

    expect(search).toHaveBeenCalledWith(project.taskRepository, '12345678', {
      includeComments: true,
    });
    expect(comment).not.toHaveBeenCalledWith(
      identifierTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes[0]?.outcome).toBe('recordedToDigest');
  });

  it('comments on an identifier-only task when ignore names it as the destination', async () => {
    const identifierTask = task('102', 'Identifier task');

    const { comment } = await runWith({
      category: 'ignore',
      candidateIssueUrl: identifierTask.issueUrl,
      mentioningTasks: [identifierTask],
    });

    expect(comment).toHaveBeenCalledWith(
      identifierTask.issueUrl,
      expect.any(String),
    );
  });

  it('keeps record behaviour for a conversation-connected task', async () => {
    const conversationTask = task('103', 'Conversation task');

    const { comment, result } = await runWith({
      category: 'record',
      candidateIssueUrl: conversationTask.issueUrl,
      conversationTasks: [conversationTask],
    });

    expect(comment).toHaveBeenCalledWith(
      conversationTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes[0]).toEqual(
      expect.objectContaining({
        outcome: 'threadMatchedNotWoken',
        issueUrl: conversationTask.issueUrl,
        category: 'record',
      }),
    );
  });

  it('keeps ignore behaviour for a conversation-connected task', async () => {
    const conversationTask = task('104', 'Conversation task');

    const { comment, result } = await runWith({
      category: 'ignore',
      candidateIssueUrl: conversationTask.issueUrl,
      conversationTasks: [conversationTask],
    });

    expect(comment).toHaveBeenCalledWith(
      conversationTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes[0]).toEqual(
      expect.objectContaining({
        outcome: 'threadMatchedNotWoken',
        issueUrl: conversationTask.issueUrl,
        category: 'ignore',
      }),
    );
  });
});
