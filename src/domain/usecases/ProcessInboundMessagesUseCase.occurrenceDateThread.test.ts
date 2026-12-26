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

const task = (issueNumber: string, title: string): CandidateTask => ({
  issueUrl: `https://github.com/example-owner/example-tasks/issues/${issueNumber}`,
  title,
});

const chatMessage = (subject: string): InboundMessage => ({
  messageId: 'm1',
  channel: 'chat',
  conversationId: 'spaces/example/threads/T1',
  senderAddress: 'users/111',
  sentAtIso: '2026-12-22T00:00:00Z',
  subject,
  body: 'Message body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
});

const gmailMessage = (subject: string): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'conversation-1',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-22T00:00:00Z',
  subject,
  body: 'Message body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
});

const run = async ({
  inbound,
  recordingTasks = [],
  searchTasks = [],
  sentRecordTasks = [],
}: {
  inbound: InboundMessage;
  recordingTasks?: CandidateTask[];
  searchTasks?: CandidateTask[];
  sentRecordTasks?: CandidateTask[];
}) => {
  const triage = jest.fn<
    Promise<InboundTriageRunResult>,
    [{ model: string; prompt: string }]
  >(async (_request) => ({
    rawText: JSON.stringify({ judgements: [] }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => searchTasks),
    searchOpenTasksRecordingConversation: jest.fn(async () => recordingTasks),
    taskRecordsConversation: jest.fn(async () => true),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => sentRecordTasks),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => task('999', 'Created task')),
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
    sentMessagesOfThread: jest.fn(async () => [
      { sentMessageId: 'sent-1', sentAtIso: '2026-12-21T00:00:00Z' },
    ]),
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [inbound],
    reserveNewTask: () => true,
  });

  return triage;
};

describe('ProcessInboundMessagesUseCase occurrence-date conversation candidates', () => {
  it.each(['Re: Weekly sync 22 Dec 2026', "Notes: 'Weekly sync' 22 Dec 2026"])(
    'keeps an undated task that records the conversation for subject "%s"',
    async (subject) => {
      const conversationTask = task('101', 'Weekly sync notes');
      const triage = await run({
        inbound: chatMessage(subject),
        recordingTasks: [conversationTask],
      });

      expect(triage.mock.calls[0][0].prompt).toContain(
        conversationTask.issueUrl,
      );
    },
  );

  it('excludes an undated unrelated search task for a dated notes subject', async () => {
    const unrelatedTask = task('102', 'Unrelated open task');
    const triage = await run({
      inbound: gmailMessage("Notes: 'Weekly sync' 22 Dec 2026"),
      searchTasks: [unrelatedTask],
    });

    expect(triage.mock.calls[0][0].prompt).not.toContain(
      unrelatedTask.issueUrl,
    );
  });

  it('keeps an undated sent-record task for a dated notes subject in the same thread', async () => {
    const sentRecordTask = task('103', 'Weekly sync notes');
    const triage = await run({
      inbound: gmailMessage("Notes: 'Weekly sync' 22 Dec 2026"),
      sentRecordTasks: [sentRecordTask],
    });

    expect(triage.mock.calls[0][0].prompt).toContain(sentRecordTask.issueUrl);
  });

  it('keeps an undated tracker-key task named in a dated notes subject', async () => {
    const trackerKeyTask = task('104', '[ABC-12] Weekly sync');
    const triage = await run({
      inbound: gmailMessage("Notes: [ABC-12] 'Weekly sync' 22 Dec 2026"),
      searchTasks: [trackerKeyTask],
    });

    expect(triage.mock.calls[0][0].prompt).toContain(trackerKeyTask.issueUrl);
  });

  it('keeps an undated platform-identifier task named in a dated notes subject', async () => {
    const platformIdentifierTask = task('105', 'Talk room 12345678 follow-up');
    const triage = await run({
      inbound: {
        ...gmailMessage(
          "Notes: 'Weekly sync' Talk room ID: 12345678 22 Dec 2026",
        ),
        body: 'Please reply on the platform.',
      },
      searchTasks: [platformIdentifierTask],
    });

    expect(triage.mock.calls[0][0].prompt).toContain(
      platformIdentifierTask.issueUrl,
    );
  });
});
