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
  counterpartyTasks?: CandidateTask[];
  subject?: string;
};

const runWith = async ({
  category,
  candidateIssueUrl,
  conversationTasks = [],
  mentioningTasks = [],
  counterpartyTasks = [],
  subject = inboundMessage.subject,
}: RunOptions) => {
  const search = jest.fn(
    async (
      _repository: { taskRepository: string; projectUrl: string },
      term: string,
    ) => {
      if (term === '12345678') return mentioningTasks;
      if (term === 'Example Service') return counterpartyTasks;
      return [];
    },
  );
  const comment = jest.fn(async () => undefined);
  let triagePrompt = '';
  const triage = jest.fn(async ({ prompt }: { prompt: string }) => {
    triagePrompt = prompt;
    return {
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: inboundMessage.messageId,
            category,
            ...(candidateIssueUrl === undefined ? {} : { candidateIssueUrl }),
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    };
  });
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
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [{ ...inboundMessage, subject }],
    reserveNewTask: () => true,
  });
  return { comment, result, search, triagePrompt };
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

      expect(search).toHaveBeenCalledWith(project, '12345678', {
        includeComments: true,
        includeInboundWrittenComments: true,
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

    expect(search).toHaveBeenCalledWith(project, '12345678', {
      includeComments: true,
      includeInboundWrittenComments: true,
    });
    expect(comment).not.toHaveBeenCalledWith(
      identifierTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes[0]?.outcome).toBe('ignored');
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

  it('comments on the named counterparty task instead of an identifier-only task', async () => {
    const identifierTask = task('106', 'Identifier task');
    const counterpartyTask = task('107', 'Example Service follow-up');

    const { comment, triagePrompt } = await runWith({
      category: 'record',
      candidateIssueUrl: counterpartyTask.issueUrl,
      subject: '[Example Service] Filing completed',
      mentioningTasks: [identifierTask],
      counterpartyTasks: [counterpartyTask],
    });

    expect(triagePrompt).toContain(identifierTask.issueUrl);
    expect(triagePrompt).toContain(counterpartyTask.issueUrl);
    expect(comment).toHaveBeenCalledWith(
      counterpartyTask.issueUrl,
      expect.any(String),
    );
    expect(comment).not.toHaveBeenCalledWith(
      identifierTask.issueUrl,
      expect.any(String),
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
