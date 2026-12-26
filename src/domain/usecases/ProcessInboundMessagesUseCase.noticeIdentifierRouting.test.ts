import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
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

const message: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-22T00:00:00Z',
  subject: 'New message',
  body: 'Message body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

const task = (issueNumber: string, title: string): CandidateTask => ({
  issueUrl: `https://github.com/example-owner/example-tasks/issues/${issueNumber}`,
  title,
});

type RunOptions = {
  inbound?: InboundMessage;
  mentioningTasks?: CandidateTask[];
  conversationTasks?: CandidateTask[];
  taskRecordsConversation?: InboundTaskRepository['taskRecordsConversation'];
  triageTask: CandidateTask;
};

const runWith = async ({
  inbound = message,
  mentioningTasks = [],
  conversationTasks = [],
  taskRecordsConversation,
  triageTask,
}: RunOptions) => {
  const search = jest.fn(async () => mentioningTasks);
  const recordingSearch = jest.fn(async () => conversationTasks);
  const comment = jest.fn(async () => undefined);
  const triage = jest.fn(
    async (_request: { model: string; prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: inbound.messageId,
            category: 'record',
            candidateIssueUrl: triageTask.issueUrl,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }),
  );
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: search,
    searchOpenTasksRecordingConversation: recordingSearch,
    taskRecordsConversation,
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask: jest.fn(async () => task('99', 'Created task')),
  };
  const triageRepository: InboundTriageRepository = {
    runTriage: withDistinctiveNameExtraction(triage),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: jest.fn(async () => undefined),
  };
  await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: jest.fn(async () => []),
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inbound],
    reserveNewTask: () => true,
  });
  return { comment, search, recordingSearch, triage };
};

describe('ProcessInboundMessagesUseCase notice identifier routing', () => {
  it('records a labelled 16-digit identifier notice on its identifier task instead of its conversation task', async () => {
    const conversationTask = task('101', 'Open task A');
    const identifierTask = task('102', 'Open task B');
    const identifier = '1234567890123456';

    const { comment, triage } = await runWith({
      inbound: {
        ...message,
        body: `application number: ${identifier}`,
      },
      conversationTasks: [conversationTask],
      mentioningTasks: [identifierTask],
      triageTask: conversationTask,
    });

    expect(triage.mock.calls[0][0].prompt).toContain(conversationTask.issueUrl);
    expect(comment.mock.calls).toEqual([
      [identifierTask.issueUrl, expect.any(String)],
    ]);
  });

  it('extracts a labelled 16-digit identifier and searches open tasks with it', async () => {
    const identifierTask = task('103', 'Open task with application number');
    const identifier = '1234567890123456';
    const { comment, search } = await runWith({
      inbound: {
        ...message,
        body: `application number: ${identifier}`,
      },
      mentioningTasks: [identifierTask],
      triageTask: identifierTask,
    });

    expect(search).toHaveBeenCalledWith(project, identifier, {
      includeComments: true,
      includeInboundWrittenComments: true,
    });
    expect(comment).toHaveBeenCalledWith(
      identifierTask.issueUrl,
      expect.any(String),
    );
  });

  it('does not record a notice on an explicitly different occurrence date task', async () => {
    const differentOccurrenceTask = task(
      '104',
      '2026-12-14 weekly sync Open task',
    );
    const { comment } = await runWith({
      inbound: {
        ...message,
        subject: "Notes: 'Weekly sync' 22 Dec 2026",
      },
      mentioningTasks: [differentOccurrenceTask],
      triageTask: differentOccurrenceTask,
    });

    expect(comment).not.toHaveBeenCalledWith(
      differentOccurrenceTask.issueUrl,
      expect.any(String),
    );
  });

  it.each([
    {
      title: '2025-12-22 Open task A',
      subject: "Notes: 'Weekly sync' 22 Dec 2026",
    },
  ])(
    'does not record a notice when the occurrence year differs from the task title: $title',
    async ({ title, subject }) => {
      const differentYearTask = task('107', title);
      const { comment } = await runWith({
        inbound: { ...message, subject },
        mentioningTasks: [differentYearTask],
        triageTask: differentYearTask,
      });

      expect(comment).not.toHaveBeenCalledWith(
        differentYearTask.issueUrl,
        expect.any(String),
      );
    },
  );

  it('does not route an identifier match recorded in another chat space', async () => {
    const conversationTask = task('109', 'Open task A');
    const identifierTask = task('108', 'Open task A');
    const identifier = '1234567890123456';

    const { comment } = await runWith({
      inbound: {
        ...message,
        channel: 'chat',
        conversationId: 'spaces/X/threads/T1',
        body: `application number: ${identifier}`,
      },
      conversationTasks: [conversationTask, identifierTask],
      mentioningTasks: [identifierTask],
      taskRecordsConversation: jest.fn(
        async (candidate) => candidate.issueUrl !== identifierTask.issueUrl,
      ),
      triageTask: identifierTask,
    });

    expect(comment).not.toHaveBeenCalledWith(
      identifierTask.issueUrl,
      expect.any(String),
    );
  });

  it('records a notice on the only task holding its conversation when no identifier is labelled', async () => {
    const conversationTask = task('105', 'Open task A');
    const { comment } = await runWith({
      conversationTasks: [conversationTask],
      triageTask: conversationTask,
    });

    expect(comment).toHaveBeenCalledWith(
      conversationTask.issueUrl,
      expect.any(String),
    );
  });

  it('keeps a same-date recurring meeting task as a candidate for triage', async () => {
    const sameOccurrenceTask = task('106', '2026-12-22 weekly sync Open task');
    const { comment } = await runWith({
      inbound: {
        ...message,
        subject: "Notes: 'Weekly sync' 22 Dec 2026 SMS 090-1234-5678",
      },
      mentioningTasks: [sameOccurrenceTask],
      triageTask: sameOccurrenceTask,
    });

    expect(comment).toHaveBeenCalledWith(
      sameOccurrenceTask.issueUrl,
      expect.any(String),
    );
  });
});
