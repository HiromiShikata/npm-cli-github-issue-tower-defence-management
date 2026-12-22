import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundNextActionRepository } from './adapter-interfaces/InboundNextActionRepository';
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

const phoneNumber = '09000000001';
const task: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/42',
  title: 'Example lead request',
};
const digest: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/43',
  title: '連絡の記録（宛先なし） 2026-12-22',
};

const callNotice: InboundMessage = {
  messageId: 'call-notice-1',
  channel: 'gmail',
  conversationId: 'call-thread-1',
  senderAddress: 'notification@example.test',
  sentAtIso: '2026-12-22T00:00:00Z',
  subject: `(${phoneNumber})さんから着信`,
  body: `(${phoneNumber})さんから着信がありました。`,
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

type RunOptions = {
  mentioningTasks?: CandidateTask[];
  digestTask?: CandidateTask | null;
};

const run = async ({
  mentioningTasks = [],
  digestTask = null,
}: RunOptions = {}) => {
  const searchOpenTasksMentioning = jest.fn(
    async (
      _repository: string,
      searchText: string,
      options?: { includeComments?: boolean },
    ) =>
      searchText === phoneNumber && options?.includeComments === true
        ? mentioningTasks
        : [],
  );
  const commentOnTask = jest.fn(async () => undefined);
  const createTask = jest.fn(async () => digest);
  const findTaskByExactTitleUpdatedSince = jest.fn(async () => digestTask);
  const clearNextActionIfSet = jest.fn(async () => true);
  const triageRepository: InboundTriageRepository = {
    runTriage: jest.fn(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: callNotice.messageId,
            category: 'record',
            candidateIssueUrl: null,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    })),
  };
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning,
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince,
    commentOnTask,
    createTask,
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: jest.fn(async () => false),
    markProcessed: jest.fn(async () => undefined),
  };
  const nextActionRepository: InboundNextActionRepository = {
    clearNextActionIfSet,
  };

  const result = await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    nextActionRepository,
  }).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [callNotice],
    reserveNewTask: () => true,
  });

  return {
    result,
    searchOpenTasksMentioning,
    commentOnTask,
    createTask,
    findTaskByExactTitleUpdatedSince,
    clearNextActionIfSet,
  };
};

describe('ProcessInboundMessagesUseCase call notice phone routing', () => {
  it('records a call notice on the open task found by its phone number in a comment', async () => {
    const fakes = await run({ mentioningTasks: [task] });

    expect(fakes.searchOpenTasksMentioning).toHaveBeenCalledWith(
      project.taskRepository,
      phoneNumber,
      { includeComments: true },
    );
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.findTaskByExactTitleUpdatedSince).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.clearNextActionIfSet).toHaveBeenCalledWith(task.issueUrl);
  });

  it('records a call notice with no matching task on the open digest', async () => {
    const fakes = await run({ digestTask: digest });

    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      digest.issueUrl,
      expect.any(String),
    );
    expect(fakes.findTaskByExactTitleUpdatedSince).toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.result.outcomes[0]).toMatchObject({
      outcome: 'recordedToDigest',
      issueUrl: digest.issueUrl,
    });
  });
});
