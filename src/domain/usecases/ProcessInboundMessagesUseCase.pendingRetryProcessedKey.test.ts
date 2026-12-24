import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundOutcomeBatch } from './ProcessInboundMessagesUseCase';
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
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const retriedMessage: InboundMessage = {
  messageId: 'retry0000000001',
  channel: 'gmail',
  conversationId: 'thread0000000009',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-20T02:00:00Z',
  subject: 'Inquiry [ABC-1]',
  body: 'Inquiry body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

const retriedKey = 'gmail:retry0000000001';

const existingTask: CandidateTask = {
  issueUrl: 'https://github.com/example/tasks/issues/7',
  title: 'Existing task [ABC-1]',
};

const judgingActionOnExistingTask = (): jest.Mock<
  Promise<InboundTriageRunResult>,
  [{ model: string; prompt: string }]
> =>
  jest.fn<Promise<InboundTriageRunResult>, [{ model: string; prompt: string }]>(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: retriedMessage.messageId,
          category: 'action',
          candidateIssueUrl: existingTask.issueUrl,
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));

const repositoriesOf = (processed: Set<string>) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async (_repository, term) =>
      term === 'ABC-1' ? [existingTask] : [],
    ),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => existingTask),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: jest.fn(async (key: string) => processed.has(key)),
    markProcessed: jest.fn(async (keys: string[]) => {
      for (const key of keys) processed.add(key);
    }),
  };
  return { taskRepository, processedStateRepository };
};

describe('ProcessInboundMessagesUseCase pending Gmail retries whose key is already processed', () => {
  it('triages and acts on a pending retry even though its key is already processed, without creating a duplicate task', async () => {
    const processed = new Set([retriedKey]);
    const { taskRepository, processedStateRepository } = repositoriesOf(
      processed,
    );
    const triage = judgingActionOnExistingTask();
    const triageRepository: InboundTriageRepository = { runTriage: triage };

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository,
      triageRepository,
      processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [retriedMessage],
      pendingRetryMessageKeys: new Set([retriedKey]),
      reserveNewTask: () => true,
    });

    expect(triage).toHaveBeenCalledTimes(1);
    expect(taskRepository.createTask).not.toHaveBeenCalled();
    expect(taskRepository.commentOnTask).toHaveBeenCalledWith(
      existingTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes.map((outcome) => outcome.messageKey)).toEqual([
      retriedKey,
    ]);
    expect(result.outcomes[0].outcome).toBe('actionOnExistingTask');
    expect(processedStateRepository.markProcessed).toHaveBeenCalledWith([
      retriedKey,
    ]);
  });

  it('still skips a processed message that is not a pending retry, with no triage and no outcome', async () => {
    const processed = new Set([retriedKey]);
    const { taskRepository, processedStateRepository } = repositoriesOf(
      processed,
    );
    const triage = judgingActionOnExistingTask();

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository,
      triageRepository: { runTriage: triage },
      processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [retriedMessage],
      pendingRetryMessageKeys: new Set(),
      reserveNewTask: () => true,
    });

    expect(triage).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([]);
  });

  it('gives a body-done pending retry a terminal outcome when every sent-record comment was already posted by an earlier attempt', async () => {
    const sentRecordTasks: CandidateTask[] = [
      { issueUrl: 'https://github.com/example/tasks/issues/1', title: 'A' },
      { issueUrl: 'https://github.com/example/tasks/issues/2', title: 'B' },
    ];
    const replyMessage: InboundMessage = {
      ...retriedMessage,
      subject: 'Reply',
      body: 'Reply body',
    };
    const processed = new Set([
      retriedKey,
      `inbound-body-done:${retriedKey}`,
      `inbound-sent-record:${retriedKey}:${sentRecordTasks[0].issueUrl}`,
      `inbound-sent-record:${retriedKey}:${sentRecordTasks[1].issueUrl}`,
    ]);
    const { taskRepository, processedStateRepository } = repositoriesOf(
      processed,
    );
    const commentOnTask = jest.fn(async () => undefined);
    const triage = jest.fn<
      Promise<InboundTriageRunResult>,
      [{ model: string; prompt: string }]
    >(async () => {
      throw new Error('triage must not run on the body-done retry path');
    });

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository: {
        ...taskRepository,
        searchOpenTasksMentioningSentMessages: jest.fn(
          async () => sentRecordTasks,
        ),
        commentOnTask,
      },
      triageRepository: { runTriage: triage },
      processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => [
        {
          sentMessageId: 'message0000000001',
          sentAtIso: '2026-12-20T00:00:00Z',
        },
      ]),
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [replyMessage],
      pendingRetryMessageKeys: new Set([retriedKey]),
      reserveNewTask: () => true,
    });

    expect(commentOnTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: retriedKey,
        outcome: 'recorded',
        issueUrl: sentRecordTasks[0].issueUrl,
      },
    ]);
    expect(processedStateRepository.markProcessed).toHaveBeenCalledWith([
      retriedKey,
    ]);
  });

  it('commits a message processed key only after the batch outcomes have been handed to the caller', async () => {
    const order: string[] = [];
    const processed = new Set<string>();
    const { taskRepository, processedStateRepository } = repositoriesOf(
      processed,
    );
    const onBatchOutcomes = jest.fn(async (_batch: InboundOutcomeBatch) => {
      order.push('batchOutcomes');
    });
    const markProcessed = processedStateRepository.markProcessed;
    processedStateRepository.markProcessed = jest.fn(async (keys: string[]) => {
      order.push(`markProcessed:${keys.join(',')}`);
      return markProcessed(keys);
    });
    const ignoredMessage: InboundMessage = {
      ...retriedMessage,
      messageId: 'ignored0000000002',
      subject: 'Newsletter',
    };
    const triage = jest.fn<
      Promise<InboundTriageRunResult>,
      [{ model: string; prompt: string }]
    >(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: ignoredMessage.messageId,
            category: 'ignore',
            candidateIssueUrl: null,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository,
      triageRepository: { runTriage: triage },
      processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [ignoredMessage],
      reserveNewTask: () => true,
      onBatchOutcomes,
    });

    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual([
      'ignored',
    ]);
    expect(onBatchOutcomes).toHaveBeenCalledTimes(1);
    expect(order).toEqual([
      'batchOutcomes',
      `markProcessed:gmail:${ignoredMessage.messageId}`,
    ]);
  });
});
