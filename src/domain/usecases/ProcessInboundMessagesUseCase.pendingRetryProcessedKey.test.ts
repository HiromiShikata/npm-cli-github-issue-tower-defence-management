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

describe('ProcessInboundMessagesUseCase processed-key skips', () => {
  it('skips a pending retry whose key is already processed', async () => {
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
      skippedMessageLog: { append: jest.fn(async () => undefined) },
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [retriedMessage],
      reserveNewTask: () => true,
      onAlreadyProcessed,
    });

    expect(triage).not.toHaveBeenCalled();
    expect(repositories.createTask).not.toHaveBeenCalled();
    expect(repositories.commentOnTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([]);
    expect(onAlreadyProcessed).toHaveBeenCalledWith(retriedKey);
    expect(repositories.markProcessed).not.toHaveBeenCalled();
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
      reserveNewTask: () => true,
    });

    expect(triage).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([]);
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

  it('does not commit a calendar decline key when the pre-mark save fails', async () => {
    const processed = new Set<string>();
    const repositories = repositoriesOf(processed);
    const message: InboundMessage & { origin: 'calendarDecline' } = {
      messageId: 'calendar-decline:event-1:attendee@example.com',
      channel: 'gmail',
      conversationId: 'calendar-decline:event-1',
      senderAddress: 'attendee@example.com',
      senderDisplayName: null,
      sentAtIso: '2026-12-29T01:02:03Z',
      subject: 'Calendar decline: Sample meeting (2026-12-29T10:00:00Z)',
      body: 'Calendar decline for Sample meeting.',
      labelIds: [],
      isSentByMailbox: false,
      origin: 'calendarDecline',
    };
    const key = `gmail:${message.messageId}`;
    const onBeforeProcessedMark = jest.fn(async () => {
      throw new Error('pre-mark save failed');
    });

    const result = await new ProcessInboundMessagesUseCase({
      taskRepository: repositories.taskRepository,
      triageRepository: {
        runTriage: actionOnExistingTaskTriage(),
      },
      processedStateRepository: repositories.processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      sentMessagesOfThread: jest.fn(async () => []),
      skippedMessageLog: { append: jest.fn(async () => undefined) },
    }).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message],
      reserveNewTask: () => true,
      onBeforeProcessedMark,
    });

    expect(repositories.markProcessed).not.toHaveBeenCalledWith([key]);
    expect(result.outcomes).toContainEqual(
      expect.objectContaining({ messageKey: key, outcome: 'failed' }),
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

  it('calls onAlreadyProcessed for a pending retry whose key is already processed', async () => {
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
      reserveNewTask: () => true,
      onAlreadyProcessed,
    });

    expect(triage).not.toHaveBeenCalled();
    expect(onAlreadyProcessed).toHaveBeenCalledWith(retriedKey);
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
      reserveNewTask: () => true,
      onAlreadyProcessed,
    });

    expect(onAlreadyProcessed).toHaveBeenCalledTimes(1);
    expect(onAlreadyProcessed).toHaveBeenCalledWith(retriedKey);
    expect(triage).toHaveBeenCalledTimes(1);
  });
});
