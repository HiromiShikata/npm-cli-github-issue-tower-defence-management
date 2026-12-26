import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const NOTES_BOT_ADDRESS = 'notes-bot@example.com';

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

const newMeetingMessage = (
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'thread-new-meeting',
  senderAddress: NOTES_BOT_ADDRESS,
  sentAtIso: '2026-12-22T08:33:00Z',
  subject: 'Meeting notes: Weekly sync',
  body: [
    'Minutes of the new meeting held today.',
    '',
    'Action items:',
    '- Send the draft to the team.',
  ].join('\n'),
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
  ...overrides,
});

const unrelatedTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/1',
  title: 'Follow up the earlier sync',
  body: [
    'Goal: follow up the earlier sync.',
    '',
    `Earlier mail from ${NOTES_BOT_ADDRESS}:`,
    '> Meeting notes: Earlier sync',
    '> Action items:',
    '> - Book the room.',
  ].join('\n'),
};

const conversationTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/2',
  title: 'Weekly sync thread',
};

const identifierTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/3',
  title: 'Application follow-up',
};

const caseTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/4',
  title: '[CASE-12] Weekly sync case',
};

const newTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/99',
  title: 'Meeting notes: Weekly sync',
};

const noSearchResults = async (): Promise<CandidateTask[]> => [];

const runIngest = async (options: {
  messages?: InboundMessage[];
  searchOpenTasksMentioning?: (
    repository: { taskRepository: string; projectUrl: string },
    text: string,
  ) => Promise<CandidateTask[]>;
  searchOpenTasksRecordingConversation?: () => Promise<CandidateTask[]>;
  searchOpenTasksMentioningAny?: () => Promise<CandidateTask[]>;
}) => {
  const runTriage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async ({ prompt }) => {
    const pickedUrl = prompt.includes(unrelatedTask.issueUrl)
      ? unrelatedTask.issueUrl
      : 'new';
    return {
      rawText: JSON.stringify({
        judgements: [
          { messageId: 'm1', category: 'action', candidateIssueUrl: pickedUrl },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    };
  });
  const createTask = jest.fn(async () => newTask);
  const commentOnTask = jest.fn(async () => undefined);
  const searchOpenTasksMentioning = jest.fn(
    options.searchOpenTasksMentioning ?? noSearchResults,
  );
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning,
    searchOpenTasksMentioningAny: jest.fn(
      options.searchOpenTasksMentioningAny ?? noSearchResults,
    ),
    searchOpenTasksRecordingConversation: jest.fn(
      options.searchOpenTasksRecordingConversation ?? noSearchResults,
    ),
    searchOpenTasksMentioningSentMessages: jest.fn(noSearchResults),
    taskRecordsConversation: async () => true,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask,
  };
  const useCase = new ProcessInboundMessagesUseCase({
    taskRepository,
    processedStateRepository: {
      isProcessed: async () => false,
      markProcessed: jest.fn(async () => undefined),
    },
    triageRepository: { runTriage },
    threadIdOfRfcMessageId: jest.fn(async () => null),
  });
  const result = await useCase.execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: options.messages ?? [newMeetingMessage()],
    reserveNewTask: () => true,
  });
  const triagePrompt = runTriage.mock.calls[0]?.[0].prompt ?? '';
  return { result, triagePrompt, createTask, commentOnTask };
};

const searchOnlyBySender = async (
  _repository: { taskRepository: string; projectUrl: string },
  text: string,
): Promise<CandidateTask[]> =>
  text === NOTES_BOT_ADDRESS ? [unrelatedTask] : [];

describe('ProcessInboundMessagesUseCase sender address alone is not a link to a task', () => {
  it('does not list the unrelated task that only shares the sender address', async () => {
    const { triagePrompt } = await runIngest({
      searchOpenTasksMentioning: searchOnlyBySender,
    });

    expect(triagePrompt).not.toContain(unrelatedTask.issueUrl);
  });

  it('creates a new task instead of appending a new meeting to the unrelated task', async () => {
    const { result, createTask, commentOnTask } = await runIngest({
      searchOpenTasksMentioning: searchOnlyBySender,
    });

    expect(commentOnTask).not.toHaveBeenCalled();
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(result.outcomes).toEqual([
      expect.objectContaining({
        messageKey: 'gmail:m1',
        outcome: 'taskCreated',
      }),
    ]);
  });

  it('keeps listing a task that shares the conversation id with the message', async () => {
    const { triagePrompt } = await runIngest({
      searchOpenTasksMentioning: searchOnlyBySender,
      searchOpenTasksRecordingConversation: async () => [conversationTask],
    });

    expect(triagePrompt).toContain(conversationTask.issueUrl);
    expect(triagePrompt).not.toContain(unrelatedTask.issueUrl);
  });

  it('keeps listing a task that shares a platform identifier with the message', async () => {
    const { triagePrompt } = await runIngest({
      messages: [newMeetingMessage({ body: 'ID: 123456' })],
      searchOpenTasksMentioning: searchOnlyBySender,
      searchOpenTasksMentioningAny: async () => [identifierTask],
    });

    expect(triagePrompt).toContain(identifierTask.issueUrl);
    expect(triagePrompt).not.toContain(unrelatedTask.issueUrl);
  });

  it('keeps listing a task that shares the case identifier of the subject', async () => {
    const { triagePrompt } = await runIngest({
      messages: [newMeetingMessage({ subject: '[CASE-12] Weekly sync' })],
      searchOpenTasksMentioning: async (_repository, text) => {
        if (text === 'CASE-12') return [caseTask];
        return searchOnlyBySender(_repository, text);
      },
    });

    expect(triagePrompt).toContain(caseTask.issueUrl);
    expect(triagePrompt).not.toContain(unrelatedTask.issueUrl);
  });
});
