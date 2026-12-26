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
  conversationId: 'thread-m1',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: '[PROJ-374] notice',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

const wrongTask: CandidateTask = {
  issueUrl: 'https://example.atlassian.net/browse/OTHER-9',
  title: 'OTHER-9 task',
};
const matchingTask: CandidateTask = {
  issueUrl: 'https://example.atlassian.net/browse/PROJ-374',
  title: 'PROJ-374 task',
};

type Fakes = {
  triage: jest.Mock<
    Promise<InboundTriageRunResult>,
    [{ model: string; prompt: string }]
  >;
  search: jest.Mock;
  recordingSearch: jest.Mock;
  sentMessageSearch: jest.Mock;
  sentMessagesOfThread: jest.Mock;
  comment: jest.Mock;
  createTask: jest.Mock;
  findTaskByExactTitleUpdatedSince: jest.Mock;
  processed: Set<string>;
  markProcessed: jest.Mock;
};

const fakesWith = (overrides: Partial<Fakes> = {}): Fakes => ({
  triage: jest.fn(async (_request: { model: string; prompt: string }) => ({
    rawText: JSON.stringify({ judgements: [] }),
    inputTokens: 1,
    outputTokens: 1,
  })),
  search: jest.fn(async () => []),
  recordingSearch: jest.fn(async () => []),
  sentMessageSearch: jest.fn(async () => []),
  sentMessagesOfThread: jest.fn(async () => []),
  comment: jest.fn(async () => undefined),
  createTask: jest.fn(async () => ({
    issueUrl: 'https://example.atlassian.net/browse/OTHER-9',
    title: 'new task',
  })),
  findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
  processed: new Set<string>(),
  markProcessed: jest.fn(async () => undefined),
  ...overrides,
});

const useCaseWith = (fakes: Fakes) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksRecordingConversation: fakes.recordingSearch,
    searchOpenTasksMentioningSentMessages: fakes.sentMessageSearch,
    findTaskByExactTitleUpdatedSince: fakes.findTaskByExactTitleUpdatedSince,
    commentOnTask: fakes.comment,
    createTask: fakes.createTask,
  };
  const triageRepository: InboundTriageRepository = { runTriage: fakes.triage };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => fakes.processed.has(key),
    markProcessed: fakes.markProcessed,
  };
  return new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: fakes.sentMessagesOfThread,
  });
};

const run = (fakes: Fakes) =>
  useCaseWith(fakes).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [message],
    reserveNewTask: () => true,
  });

describe('ProcessInboundMessagesUseCase tracker key destination', () => {
  it.each([
    {
      name: 'does not record on a different tracker issue and searches by the key',
      keyTasks: [],
      triageTask: wrongTask,
      expectedCommentCalls: [],
    },
    {
      name: 'records on the task returned for the tracker key',
      keyTasks: [matchingTask],
      triageTask: matchingTask,
      expectedCommentCalls: [[matchingTask.issueUrl, expect.any(String)]],
    },
  ])('$name', async ({ keyTasks, triageTask, expectedCommentCalls }) => {
    const fakes = fakesWith({
      search: jest.fn(
        async (
          _repository: { taskRepository: string; projectUrl: string },
          term: string,
        ) => (term === 'PROJ-374' ? keyTasks : [wrongTask]),
      ),
      triage: jest.fn(async (_request: { model: string; prompt: string }) => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: message.messageId,
              category: 'record',
              candidateIssueUrl: triageTask.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    await run(fakes);

    expect(fakes.search).toHaveBeenNthCalledWith(1, project, 'PROJ-374', {
      includeTitle: true,
    });
    expect(fakes.comment.mock.calls).toEqual(expectedCommentCalls);
  });

  it('offers a tracker-key task found by its title', async () => {
    const titleMatchedTask: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/374',
      title: 'PROJ-374 sample task',
      body: 'sample body',
    };
    const fakes = fakesWith({
      search: jest.fn(
        async (
          _repository: { taskRepository: string; projectUrl: string },
          term: string,
        ) => (term === 'PROJ-374' ? [titleMatchedTask] : []),
      ),
    });

    await useCaseWith(fakes).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [{ ...message, subject: '[PROJ-374] sample subject' }],
      reserveNewTask: () => true,
    });

    const triageCalls: [{ model: string; prompt: string }][] =
      fakes.triage.mock.calls;
    expect(triageCalls[0][0].prompt).toContain(titleMatchedTask.issueUrl);
  });

  it('excludes a sent-record task whose title and body lack the inbound tracker key', async () => {
    const sentRecordTask: CandidateTask = {
      issueUrl: 'https://example.atlassian.net/browse/OTHER-9',
      title: 'OTHER-9 sample task',
      body: 'sample body',
    };
    const fakes = fakesWith({
      sentMessageSearch: jest.fn(async () => [sentRecordTask]),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
    });

    await useCaseWith(fakes).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [{ ...message, subject: '[PROJ-374] sample subject' }],
      reserveNewTask: () => true,
    });

    const triageCalls: [{ model: string; prompt: string }][] =
      fakes.triage.mock.calls;
    expect(triageCalls[0][0].prompt).not.toContain(sentRecordTask.issueUrl);
    expect(fakes.comment).not.toHaveBeenCalledWith(
      sentRecordTask.issueUrl,
      expect.any(String),
    );
  });

  it('offers and records a sent-record task matched by its view URL', async () => {
    const sentRecordTask: CandidateTask = {
      issueUrl: 'https://example.atlassian.net/browse/PROJ-374',
      title: 'sample task',
      body: 'https://example.backlog.com/view/PROJ-374',
    };
    const fakes = fakesWith({
      sentMessageSearch: jest.fn(async () => [sentRecordTask]),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      triage: jest.fn(async (_request: { model: string; prompt: string }) => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: message.messageId,
              category: 'record',
              candidateIssueUrl: sentRecordTask.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    await useCaseWith(fakes).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [{ ...message, subject: '[PROJ-374] sample subject' }],
      reserveNewTask: () => true,
    });

    const triageCalls: [{ model: string; prompt: string }][] =
      fakes.triage.mock.calls;
    expect(triageCalls[0][0].prompt).toContain(sentRecordTask.issueUrl);
    expect(fakes.comment).toHaveBeenCalledWith(
      sentRecordTask.issueUrl,
      expect.any(String),
    );
  });

  it('does not comment on a sent-record task with a different key during retry', async () => {
    const sentRecordTask: CandidateTask = {
      issueUrl: 'https://example.atlassian.net/browse/OTHER-9',
      title: 'OTHER-9 sample task',
      body: 'sample body',
    };
    const fakes = fakesWith({
      sentMessageSearch: jest.fn(async () => [sentRecordTask]),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
    });
    fakes.processed.add('inbound-body-done:gmail:m1');

    await useCaseWith(fakes).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [{ ...message, subject: '[PROJ-374] sample subject' }],
      reserveNewTask: () => true,
    });

    expect(fakes.comment).not.toHaveBeenCalledWith(
      sentRecordTask.issueUrl,
      expect.any(String),
    );
  });
});
