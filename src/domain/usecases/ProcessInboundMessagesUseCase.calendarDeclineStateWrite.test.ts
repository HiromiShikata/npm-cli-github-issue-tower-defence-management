import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { inboundMessageKeyOf } from '../services/inboundMessage/inboundTaskComment';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/1',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const existingTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/41',
  title: 'Quarterly Planning Sync follow-up',
  body: ['Conversation id: calendar-decline:event-1', 'Channel: gmail'].join(
    '\n',
  ),
};

const declineMessage = (): InboundMessage & { origin: 'calendarDecline' } => ({
  messageId: 'calendar-decline:event-1:alex.example@example.com',
  channel: 'gmail',
  conversationId: 'calendar-decline:event-1',
  senderAddress: 'alex.example@example.com',
  senderDisplayName: 'Alex Morgan',
  sentAtIso: '2026-12-29T01:02:03Z',
  subject: 'Calendar decline: Quarterly Planning Sync',
  body: 'Calendar decline for Quarterly Planning Sync.',
  labelIds: [],
  isSentByMailbox: false,
  origin: 'calendarDecline',
});

type State = {
  processedKeys: Set<string>;
  rejectMessageKeyWrite: boolean;
};

const repositoriesOf = (state: State) => {
  const commentOnTask = jest.fn(async () => undefined);
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => [existingTask]),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask: jest.fn(async () => existingTask),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => state.processedKeys.has(key),
    markProcessed: async (keys) => {
      if (
        state.rejectMessageKeyWrite &&
        keys.includes(inboundMessageKeyOf(declineMessage()))
      )
        throw new Error('processed-key state write failed');
      keys.forEach((key) => state.processedKeys.add(key));
    },
  };
  return { taskRepository, processedStateRepository, commentOnTask };
};

const execute = async (
  repositories: ReturnType<typeof repositoriesOf>,
): Promise<Awaited<ReturnType<ProcessInboundMessagesUseCase['execute']>>> =>
  new ProcessInboundMessagesUseCase({
    taskRepository: repositories.taskRepository,
    triageRepository: {
      runTriage: jest.fn(async () => ({
        rawText: JSON.stringify({ judgements: [] }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    },
    processedStateRepository: repositories.processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  }).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [declineMessage()],
    reserveNewTask: () => true,
  });

describe('ProcessInboundMessagesUseCase calendar decline state writes', () => {
  it('rejects when saving the processed key fails after posting the comment', async () => {
    const state: State = {
      processedKeys: new Set(),
      rejectMessageKeyWrite: true,
    };
    const repositories = repositoriesOf(state);

    await expect(execute(repositories)).rejects.toThrow(
      'processed-key state write failed',
    );
    expect(repositories.commentOnTask).toHaveBeenCalledTimes(1);
  });

  it('does not post the calendar decline comment again after the failed save', async () => {
    const state: State = {
      processedKeys: new Set(),
      rejectMessageKeyWrite: true,
    };
    const repositories = repositoriesOf(state);

    await expect(execute(repositories)).rejects.toThrow(
      'processed-key state write failed',
    );
    state.rejectMessageKeyWrite = false;

    await execute(repositories);

    expect(repositories.commentOnTask).toHaveBeenCalledTimes(1);
  });
});
