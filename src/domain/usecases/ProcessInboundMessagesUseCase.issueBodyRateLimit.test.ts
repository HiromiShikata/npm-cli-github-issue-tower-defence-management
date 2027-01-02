import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { inboundNewTaskBodyOf } from '../services/inboundMessage/inboundTaskComment';
import { InboundSearchRateLimitError } from '../services/inboundMessage/inboundSearchRateLimit';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-org/example-tasks',
  projectUrl: 'https://github.com/orgs/example-org/projects/1',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 10,
};

const taskUrl = 'https://github.com/example-org/example-tasks/issues/51';

const incoming: InboundMessage = {
  messageId: 'body-read-limited',
  channel: 'gmail',
  conversationId: 'old-conversation',
  senderAddress: 'bank-sender@example.test',
  senderDisplayName: null,
  sentAtIso: '2026-12-25T00:00:00Z',
  subject: 'Notice',
  body: 'A same-matter follow-up.',
  labelIds: [],
  isSentByMailbox: false,
};

const olderTask: CandidateTask = {
  issueUrl: taskUrl,
  title: 'Inbound notice task',
  body: inboundNewTaskBodyOf({
    ...incoming,
    sentAtIso: '2026-12-20T00:00:00Z',
    body: 'Original same-matter notice.',
  }),
};

const executeOnce = async (input: {
  inboundMessageRecordedOn: jest.Mock;
  commentOnTask: jest.Mock;
  markProcessed: jest.Mock;
}) => {
  const runTriage = jest.fn(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: incoming.messageId,
          category: 'record',
          candidateIssueUrl: taskUrl,
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => [olderTask]),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: input.commentOnTask,
    createTask: jest.fn(),
    searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
      tasks: [],
      commentLookupFailures: [],
    })),
    inboundMessageRecordedOn: input.inboundMessageRecordedOn,
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: input.markProcessed,
  };
  return new ProcessInboundMessagesUseCase({
    triageRepository: { runTriage },
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  }).execute({
    project,
    triageModel: 'model',
    criteriaText: 'criteria',
    messages: [incoming],
    reserveNewTask: () => true,
  });
};

describe('ProcessInboundMessagesUseCase issue body read rate limit', () => {
  it('neither posts nor marks a message whose issue body read is rate limited, then records it once after the limit lifts', async () => {
    const limit = new InboundSearchRateLimitError(
      'gh: API rate limit exceeded for installation ID 1. (HTTP 403)',
      1790000000,
    );
    const limitedCommentOnTask = jest.fn(async () => undefined);
    const limitedMarkProcessed = jest.fn(async () => undefined);
    const limited = await executeOnce({
      inboundMessageRecordedOn: jest.fn(async () => {
        throw limit;
      }),
      commentOnTask: limitedCommentOnTask,
      markProcessed: limitedMarkProcessed,
    });
    expect(limited.outcomes).toEqual([
      expect.objectContaining({
        messageKey: `gmail:${incoming.messageId}`,
        outcome: 'searchRateLimited',
        resetAtEpochSeconds: 1790000000,
      }),
    ]);
    expect(limitedCommentOnTask).not.toHaveBeenCalled();
    expect(limitedMarkProcessed).not.toHaveBeenCalled();

    const retryCommentOnTask = jest.fn(async () => undefined);
    const retryMarkProcessed = jest.fn(async () => undefined);
    const retried = await executeOnce({
      inboundMessageRecordedOn: jest.fn(async () => false),
      commentOnTask: retryCommentOnTask,
      markProcessed: retryMarkProcessed,
    });
    expect(retried.outcomes).toEqual([
      expect.objectContaining({
        messageKey: `gmail:${incoming.messageId}`,
        outcome: 'recorded',
        issueUrl: taskUrl,
      }),
    ]);
    expect(retryCommentOnTask).toHaveBeenCalledTimes(1);
    expect(retryCommentOnTask).toHaveBeenCalledWith(
      taskUrl,
      expect.stringContaining(incoming.body),
    );
    expect(retryMarkProcessed).toHaveBeenCalled();
  });

  it('reports a non-rate-limit issue body read failure as a failed outcome, not as rate limited', async () => {
    const commentOnTask = jest.fn(async () => undefined);
    const markProcessed = jest.fn(async () => undefined);
    const result = await executeOnce({
      inboundMessageRecordedOn: jest.fn(async () => {
        throw new Error('gh issue lookup failed with exit code 1: Not Found');
      }),
      commentOnTask,
      markProcessed,
    });
    expect(result.outcomes).toEqual([
      expect.objectContaining({
        messageKey: `gmail:${incoming.messageId}`,
        outcome: 'failed',
      }),
    ]);
    expect(commentOnTask).not.toHaveBeenCalled();
    expect(markProcessed).not.toHaveBeenCalled();
  });
});
