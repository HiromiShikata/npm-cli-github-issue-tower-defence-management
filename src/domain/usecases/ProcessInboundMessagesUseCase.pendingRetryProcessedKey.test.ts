import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRunResult } from './adapter-interfaces/InboundTriageRepository';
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

const actionOnExistingTaskTriage = () =>
  jest.fn<Promise<InboundTriageRunResult>, [{ model: string; prompt: string }]>(
    async () => ({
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
    }),
  );

const repositoriesOf = (processed: Set<string>) => {
  const searchOpenTasksMentioning = jest.fn(
    async (
      _repository: { taskRepository: string; projectUrl: string },
      term: string,
    ) => (term === 'ABC-1' ? [existingTask] : []),
  );
  const createTask = jest.fn(async () => existingTask);
  const commentOnTask = jest.fn(async () => undefined);
  const isProcessed = jest.fn(async (key: string) => processed.has(key));
  const markProcessed = jest.fn(async (keys: string[]) => {
    for (const key of keys) processed.add(key);
  });
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning,
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask,
  };
  return {
    taskRepository,
    processedStateRepository: { isProcessed, markProcessed },
    createTask,
    commentOnTask,
    markProcessed,
  };
};

describe('ProcessInboundMessagesUseCase pending Gmail retries whose key is already processed', () => {
  it('triages and acts on a pending retry even though its key is already processed, without creating a duplicate task', async () => {
    const processed = new Set([retriedKey]);
    const repositories = repositoriesOf(processed);
    const triage = actionOnExistingTaskTriage();

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository: repositories.taskRepository,
      triageRepository: { runTriage: triage },
      processedStateRepository: repositories.processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
      skippedMessageLog: { append: jest.fn(async () => undefined) },
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [retriedMessage],
      pendingRetryMessageKeys: new Set([retriedKey]),
      reserveNewTask: () => true,
    });

    expect(triage).toHaveBeenCalledTimes(1);
    expect(repositories.createTask).not.toHaveBeenCalled();
    expect(repositories.commentOnTask).toHaveBeenCalledWith(
      existingTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes.map((outcome) => outcome.messageKey)).toEqual([
      retriedKey,
    ]);
    expect(result.outcomes[0].outcome).toBe('actionOnExistingTask');
    expect(repositories.markProcessed).toHaveBeenCalledWith([retriedKey]);
  });

  it('skips a pending retry whose record is complete, with no triage, no second record and no outcome, and reports it through onPendingRetryRecorded', async () => {
    const processed = new Set([retriedKey]);
    const repositories = repositoriesOf(processed);
    const triage = actionOnExistingTaskTriage();
    const onPendingRetryRecorded = jest.fn();

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository: repositories.taskRepository,
      triageRepository: { runTriage: triage },
      processedStateRepository: repositories.processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [retriedMessage],
      pendingRetryMessageKeys: new Set([retriedKey]),
      pendingRetryCompletedMessageKeys: new Set([retriedKey]),
      onPendingRetryRecorded,
      reserveNewTask: () => true,
    });

    expect(triage).not.toHaveBeenCalled();
    expect(repositories.createTask).not.toHaveBeenCalled();
    expect(repositories.commentOnTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([]);
    expect(repositories.markProcessed).not.toHaveBeenCalled();
    expect(onPendingRetryRecorded).toHaveBeenCalledWith(retriedKey);
  });

  it('still skips a processed message that is not a pending retry, with no triage and no outcome', async () => {
    const processed = new Set([retriedKey]);
    const repositories = repositoriesOf(processed);
    const triage = actionOnExistingTaskTriage();

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository: repositories.taskRepository,
      triageRepository: { runTriage: triage },
      processedStateRepository: repositories.processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
      skippedMessageLog: { append: jest.fn(async () => undefined) },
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
    const repositories = repositoriesOf(processed);
    const triage = jest.fn<
      Promise<InboundTriageRunResult>,
      [{ model: string; prompt: string }]
    >(async () => {
      throw new Error('triage must not run on the body-done retry path');
    });

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository: {
        ...repositories.taskRepository,
        searchOpenTasksMentioningSentMessages: jest.fn(
          async () => sentRecordTasks,
        ),
      },
      triageRepository: { runTriage: triage },
      processedStateRepository: repositories.processedStateRepository,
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

    expect(repositories.commentOnTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: retriedKey,
        outcome: 'recorded',
        issueUrl: sentRecordTasks[0].issueUrl,
      },
    ]);
    expect(repositories.markProcessed).toHaveBeenCalledWith([retriedKey]);
  });

  it('hands each message its outcomes through onBeforeProcessedMark before committing the message processed key', async () => {
    const processed = new Set<string>();
    const repositories = repositoriesOf(processed);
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
    const onBeforeProcessedMark = jest.fn();

    await new ProcessInboundMessagesUseCase({
      taskRepository: repositories.taskRepository,
      triageRepository: { runTriage: triage },
      processedStateRepository: repositories.processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
      skippedMessageLog: { append: jest.fn(async () => undefined) },
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [ignoredMessage],
      reserveNewTask: () => true,
      onBeforeProcessedMark,
    });

    const key = `gmail:${ignoredMessage.messageId}`;
    expect(onBeforeProcessedMark).toHaveBeenCalledWith(key, [
      { messageKey: key, outcome: 'ignored' },
    ]);
    expect(onBeforeProcessedMark.mock.invocationCallOrder[0]).toBeLessThan(
      repositories.markProcessed.mock.invocationCallOrder[0],
    );
  });
});

describe('ProcessInboundMessagesUseCase onAlreadyProcessed callback', () => {
  it('calls onAlreadyProcessed with the key of a message skipped because it is already processed', async () => {
    const processed = new Set([retriedKey]);
    const repositories = repositoriesOf(processed);
    const triage = actionOnExistingTaskTriage();
    const onAlreadyProcessed = jest.fn();

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository: repositories.taskRepository,
      triageRepository: { runTriage: triage },
      processedStateRepository: repositories.processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [retriedMessage],
      reserveNewTask: () => true,
      onAlreadyProcessed,
    });

    expect(onAlreadyProcessed).toHaveBeenCalledTimes(1);
    expect(onAlreadyProcessed).toHaveBeenCalledWith(retriedKey);
    expect(triage).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([]);
  });

  it('does not call onAlreadyProcessed for a pending retry whose key is already processed', async () => {
    const processed = new Set([retriedKey]);
    const repositories = repositoriesOf(processed);
    const triage = actionOnExistingTaskTriage();
    const onAlreadyProcessed = jest.fn();

    await new ProcessInboundMessagesUseCase({
      taskRepository: repositories.taskRepository,
      triageRepository: { runTriage: triage },
      processedStateRepository: repositories.processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [retriedMessage],
      pendingRetryMessageKeys: new Set([retriedKey]),
      reserveNewTask: () => true,
      onAlreadyProcessed,
    });

    expect(triage).toHaveBeenCalledTimes(1);
    expect(onAlreadyProcessed).not.toHaveBeenCalled();
  });

  it('calls onAlreadyProcessed when a message becomes processed during triage and is left unjudged', async () => {
    const processed = new Set<string>();
    const repositories = repositoriesOf(processed);
    const triage = jest.fn<
      Promise<InboundTriageRunResult>,
      [{ model: string; prompt: string }]
    >(async () => {
      processed.add(retriedKey);
      return {
        rawText: JSON.stringify({ judgements: [] }),
        inputTokens: 1,
        outputTokens: 1,
      };
    });
    const onAlreadyProcessed = jest.fn();

    await new ProcessInboundMessagesUseCase({
      taskRepository: repositories.taskRepository,
      triageRepository: { runTriage: triage },
      processedStateRepository: repositories.processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [retriedMessage],
      pendingRetryMessageKeys: new Set(),
      reserveNewTask: () => true,
      onAlreadyProcessed,
    });

    expect(onAlreadyProcessed).toHaveBeenCalledTimes(1);
    expect(onAlreadyProcessed).toHaveBeenCalledWith(retriedKey);
    expect(triage).toHaveBeenCalledTimes(1);
  });
});
