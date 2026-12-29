import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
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
  senderDisplayName: null,
  sentAtIso: '2026-12-18T01:02:03Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
};

const ownerHeldTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/1',
  title: 'owner held',
};

const run = (withOwnerReplyTask: boolean) => {
  const readIssueStatus = jest.fn(async () => ({
    status: 'Todo by human',
    isClosed: false,
  }));
  const issueStatusRepository: InboundIssueStatusRepository = {
    readIssueStatus,
    updateIssueStatus: jest.fn(async () => undefined),
  };
  const createTask = jest.fn(async () => ({
    issueUrl: 'https://github.com/o/r/issues/9',
    title: 'created',
  }));
  const comment = jest.fn(async () => undefined);
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => [ownerHeldTask]),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask,
  };
  const useCase = new ProcessInboundMessagesUseCase({
    triageRepository: {
      runTriage: async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: ownerHeldTask.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      }),
    },
    taskRepository,
    processedStateRepository: {
      isProcessed: async () => false,
      markProcessed: async () => undefined,
    },
    issueStatusRepository,
    ...(withOwnerReplyTask
      ? { ownerReplyTask: { bodyNote: 'Reply note.' } }
      : {}),
    threadIdOfRfcMessageId: jest.fn(async () => null),
  });
  return useCase
    .execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message],
      reserveNewTask: () => true,
    })
    .then((result) => ({
      outcomes: result.outcomes,
      readIssueStatus,
      createTask,
      comment,
    }));
};

describe('ProcessInboundMessagesUseCase owner reply without the configured body note', () => {
  it('keeps the action on the owner-held issue exactly as before and reads no status', async () => {
    const { outcomes, readIssueStatus, createTask, comment } = await run(false);
    expect(readIssueStatus).not.toHaveBeenCalled();
    expect(createTask).not.toHaveBeenCalled();
    expect(comment).toHaveBeenCalledTimes(1);
    expect(outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'threadMatchedWoken',
        issueUrl: ownerHeldTask.issueUrl,
        createdTask: false,
      },
    ]);
  });

  it('routes the same action to an owner reply task when the body note is configured', async () => {
    const { outcomes, readIssueStatus } = await run(true);
    expect(readIssueStatus).toHaveBeenCalledTimes(1);
    expect(outcomes[0].outcome).toBe('ownerReplyTaskRouted');
  });
});
