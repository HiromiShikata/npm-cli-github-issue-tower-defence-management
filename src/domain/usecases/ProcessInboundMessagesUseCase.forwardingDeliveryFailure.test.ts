import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const task: CandidateTask = {
  issueUrl: 'https://github.com/example/example-tasks/issues/1',
  title: 'Synthetic task',
};

const message = (
  messageId: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: 'synthetic-thread-940001',
  senderAddress: 'mailer-daemon@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'Delivery Status Notification (Failure)',
  body: 'Message-ID: <synthetic-original@example.com>',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

const runIngest = async (inboundMessage: InboundMessage) => {
  const commentOnTask = jest.fn<Promise<void>, [string, string]>(
    async () => undefined,
  );
  const createTask = jest.fn(async () => task);
  const runTriage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => ({
    rawText: JSON.stringify({ judgements: [] }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksMentioningAny: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => [task]),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    taskRecordsConversation: jest.fn(async () => true),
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
    threadIdOfRfcMessageId: jest.fn(async () => 'synthetic-thread-940002'),
  });
  const result = await useCase.execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [inboundMessage],
    reserveNewTask: () => true,
  });
  return { result, commentOnTask, createTask, runTriage };
};

describe('ProcessInboundMessagesUseCase forwarding delivery failure', () => {
  it('creates no issue and adds no comment for a forwarding bounce', async () => {
    const testRun = await runIngest(
      message('synthetic-message-940001', {
        toAddresses: ['forward+caf_=synthetic@example.com'],
      }),
    );

    expect(testRun.createTask).not.toHaveBeenCalled();
    expect(testRun.commentOnTask).not.toHaveBeenCalled();
    expect(testRun.runTriage).not.toHaveBeenCalled();
    expect(testRun.result.outcomes).toEqual([
      {
        messageKey: 'gmail:synthetic-message-940001',
        outcome: 'skipped',
        reason: 'forwardingDeliveryFailure',
      },
    ]);
  });

  it('keeps handling an external-recipient bounce on the recorded thread', async () => {
    const testRun = await runIngest(
      message('synthetic-message-940002', {
        toAddresses: ['recipient@example.org'],
      }),
    );

    expect(testRun.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(testRun.createTask).not.toHaveBeenCalled();
    expect(testRun.result.outcomes).toEqual([
      {
        messageKey: 'gmail:synthetic-message-940002',
        outcome: 'threadMatchedWoken',
        issueUrl: task.issueUrl,
        createdTask: false,
      },
    ]);
  });
});
