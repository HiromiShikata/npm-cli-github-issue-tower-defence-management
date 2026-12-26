import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundNextActionRepository } from './adapter-interfaces/InboundNextActionRepository';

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
  senderDisplayName: null,
  sentAtIso: '2026-12-18T01:02:03Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
};

const executeWith = (
  issueStatusRepository: InboundIssueStatusRepository,
  nextActionRepository: InboundNextActionRepository,
  processedStateRepository: {
    isProcessed: jest.Mock;
    markProcessed: jest.Mock;
  },
) =>
  new ProcessInboundMessagesUseCase({
    triageRepository: {
      runTriage: jest.fn(async () => ({
        rawText: '{"judgements":[]}',
        inputTokens: 1,
        outputTokens: 1,
      })),
    },
    taskRepository: {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(async () => undefined),
      createTask: jest.fn(async () => ({
        issueUrl: 'https://github.com/o/r/issues/9',
        title: 'created',
      })),
    },
    processedStateRepository,
    issueStatusRepository,
    nextActionRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [message],
    reserveNewTask: () => true,
  });

describe('ProcessInboundMessagesUseCase cycle wrapper', () => {
  it('begins and ends one cycle for each repository per successful execute', async () => {
    const issueStatusBeginCycle = jest.fn();
    const issueStatusEndCycle = jest.fn();
    const nextActionBeginCycle = jest.fn();
    const nextActionEndCycle = jest.fn();
    const issueStatusRepository: InboundIssueStatusRepository = {
      readIssueStatus: jest.fn(async () => null),
      updateIssueStatus: jest.fn(async () => undefined),
      beginCycle: issueStatusBeginCycle,
      endCycle: issueStatusEndCycle,
    };
    const nextActionRepository: InboundNextActionRepository = {
      clearNextActionIfSet: jest.fn(async () => false),
      beginCycle: nextActionBeginCycle,
      endCycle: nextActionEndCycle,
    };
    const processedStateRepository = {
      isProcessed: jest.fn(async () => true),
      markProcessed: jest.fn(async () => undefined),
    };

    await executeWith(
      issueStatusRepository,
      nextActionRepository,
      processedStateRepository,
    );

    expect(issueStatusBeginCycle).toHaveBeenCalledTimes(1);
    expect(issueStatusEndCycle).toHaveBeenCalledTimes(1);
    expect(nextActionBeginCycle).toHaveBeenCalledTimes(1);
    expect(nextActionEndCycle).toHaveBeenCalledTimes(1);
  });

  it('ends both cycles when execute rejects', async () => {
    const issueStatusEndCycle = jest.fn();
    const nextActionEndCycle = jest.fn();
    const issueStatusRepository: InboundIssueStatusRepository = {
      readIssueStatus: jest.fn(async () => null),
      updateIssueStatus: jest.fn(async () => undefined),
      beginCycle: jest.fn(),
      endCycle: issueStatusEndCycle,
    };
    const nextActionRepository: InboundNextActionRepository = {
      clearNextActionIfSet: jest.fn(async () => false),
      beginCycle: jest.fn(),
      endCycle: nextActionEndCycle,
    };
    const processedStateRepository = {
      isProcessed: jest.fn(async () => {
        throw new Error('processing failed');
      }),
      markProcessed: jest.fn(async () => undefined),
    };

    await expect(
      executeWith(
        issueStatusRepository,
        nextActionRepository,
        processedStateRepository,
      ),
    ).rejects.toThrow('processing failed');
    expect(issueStatusEndCycle).toHaveBeenCalledTimes(1);
    expect(nextActionEndCycle).toHaveBeenCalledTimes(1);
  });
});
