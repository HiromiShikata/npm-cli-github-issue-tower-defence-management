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

const notice: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'thread-m1',
  senderAddress: 'group-forward@example.com',
  sentAtIso: '2026-12-22T00:00:00Z',
  subject: 'New message on the platform',
  body: 'Talk room ID: 12345678\nPlease reply on the platform.',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

const recordingTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/101',
  title: 'Reply to the platform talk room',
};
const unrelatedTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/102',
  title: 'Unrelated open task',
};

const runWith = async (
  search: jest.Mock,
  triageJudgementTask: CandidateTask,
  inbound: InboundMessage = notice,
  searchAny?: jest.Mock,
) => {
  const comment = jest.fn(async () => undefined);
  const triage = jest.fn(
    async (_request: { model: string; prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: inbound.messageId,
            category: 'record',
            candidateIssueUrl: triageJudgementTask.issueUrl,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }),
  );
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: search,
    ...(searchAny === undefined
      ? {}
      : { searchOpenTasksMentioningAny: searchAny }),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask: jest.fn(async () => unrelatedTask),
  };
  const triageRepository: InboundTriageRepository = { runTriage: triage };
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
  return { comment, triage };
};

describe('ProcessInboundMessagesUseCase platform identifier candidates', () => {
  it('includes inbound-record comments in the batched identifier search', async () => {
    const search = jest.fn(async () => []);
    const searchAny = jest.fn(async () => [recordingTask]);

    await runWith(search, recordingTask, notice, searchAny);

    expect(searchAny).toHaveBeenCalledWith(project, ['12345678'], {
      includeComments: true,
      includeInboundWrittenComments: true,
    });
  });

  it('includes inbound-record comments in the single-term identifier fallback', async () => {
    const search = jest.fn(async () => [recordingTask]);

    await runWith(search, recordingTask);

    expect(search).toHaveBeenCalledWith(project, '12345678', {
      includeComments: true,
      includeInboundWrittenComments: true,
    });
  });

  it('offers the task that recorded the identifier in its comments and records the notice there', async () => {
    const search = jest.fn(
      async (
        _repository: { taskRepository: string; projectUrl: string },
        term: string,
        options?: unknown,
      ) =>
        term === '12345678' &&
        typeof options === 'object' &&
        options !== null &&
        'includeComments' in options &&
        options.includeComments === true
          ? [recordingTask]
          : [unrelatedTask],
    );

    const { comment, triage } = await runWith(search, recordingTask);

    expect(search).toHaveBeenCalledWith(project, '12345678', {
      includeComments: true,
      includeInboundWrittenComments: true,
    });
    expect(triage.mock.calls[0][0].prompt).toContain(recordingTask.issueUrl);
    expect(comment.mock.calls).toEqual([
      [recordingTask.issueUrl, expect.any(String)],
    ]);
  });

  it('does not search for an identifier when the notice carries none', async () => {
    const search = jest.fn(
      async (
        _repository: { taskRepository: string; projectUrl: string },
        _term: string,
        _options?: unknown,
      ): Promise<CandidateTask[]> => [],
    );
    await runWith(search, unrelatedTask, {
      ...notice,
      body: 'Plain notice text without any identifier',
    });
    expect(search).not.toHaveBeenCalledWith(project, expect.any(String), {
      includeComments: true,
    });
  });
});
