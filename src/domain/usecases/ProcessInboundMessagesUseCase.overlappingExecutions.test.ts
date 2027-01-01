import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 10,
};

const message = (
  messageId: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: 'same-matter-thread',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-25T00:00:00Z',
  subject: 'Matter update',
  body: 'Matter update requires action.',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

const signalWithinSeconds = async (signal: Promise<void>): Promise<boolean> =>
  Promise.race([
    signal.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
  ]);

const settlementTimeout = Symbol('settlement timeout');

const settleWithinSeconds = async <Result>(
  execution: Promise<Result>,
): Promise<Result | typeof settlementTimeout> =>
  Promise.race([
    execution,
    new Promise<typeof settlementTimeout>((resolve) =>
      setTimeout(() => resolve(settlementTimeout), 3000),
    ),
  ]);

describe('ProcessInboundMessagesUseCase overlapping executions', () => {
  it('retries the later message after the earlier task creation fails', async () => {
    const processed = new Set<string>();
    const triage = jest.fn(async ({ prompt }: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
          ([, messageId]) => ({
            messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          }),
        ),
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    let firstCreateRelease!: () => void;
    let markFirstCreateEntered!: () => void;
    const firstCreateEntered = new Promise<void>((resolve) => {
      markFirstCreateEntered = resolve;
    });
    const firstCreateGate = new Promise<void>((resolve) => {
      firstCreateRelease = resolve;
    });
    let createdTasks: Array<{
      issueUrl: string;
      title: string;
    }> = [];
    let createCount = 0;
    const commentOnTask = jest.fn(async () => undefined);
    const createTask = jest.fn(async () => {
      createCount += 1;
      if (createCount === 1) {
        markFirstCreateEntered();
        await firstCreateGate;
        throw new Error('create failed');
      }
      const createdTask = {
        issueUrl: `https://github.com/example-owner/example-tasks/issues/${createCount}`,
        title: 'Matter task',
      };
      createdTasks = [...createdTasks, createdTask];
      return createdTask;
    });
    const searchOpenTasks = jest.fn(async () => createdTasks);
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: searchOpenTasks,
      searchOpenTasksRecordingConversation: searchOpenTasks,
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask,
      createTask,
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    };
    const useCase = () =>
      new ProcessInboundMessagesUseCase({
        triageRepository: { runTriage: triage },
        taskRepository,
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
      });
    const input = (inboundMessage: InboundMessage) => ({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [inboundMessage],
      reserveNewTask: () => true,
    });

    const firstExecution = useCase().execute(input(message('m1')));
    if (!(await signalWithinSeconds(firstCreateEntered))) {
      firstCreateRelease();
      throw new Error('first task creation did not start within 3 seconds');
    }
    const secondExecution = useCase().execute(
      input(message('m2', { body: 'Matter update arrived again.' })),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(createTask).toHaveBeenCalledTimes(1);
    firstCreateRelease();
    const [firstResult, secondResult] = await Promise.all([
      firstExecution,
      secondExecution,
    ]);

    expect(firstResult.outcomes).toEqual([
      expect.objectContaining({ messageKey: 'gmail:m1', outcome: 'failed' }),
    ]);
    expect(secondResult.outcomes).toEqual([
      expect.objectContaining({
        messageKey: 'gmail:m2',
        outcome: 'taskCreated',
      }),
    ]);
    expect(createTask).toHaveBeenCalledTimes(2);
    expect(processed).toEqual(new Set(['gmail:m2']));
  });

  it('processes the later message after the earlier message is rate limited', async () => {
    const processed = new Set<string>();
    const triage = jest.fn(async ({ prompt }: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
          ([, messageId]) => ({
            messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          }),
        ),
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/1',
      title: 'Matter task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: async () => [],
      searchOpenTasksRecordingConversation: async () => [],
      findTaskByExactTitleUpdatedSince: async () => null,
      commentOnTask,
      createTask,
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    };
    const useCase = () =>
      new ProcessInboundMessagesUseCase({
        triageRepository: { runTriage: triage },
        taskRepository,
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
      });
    let resolveSecondExecution!: (result: { outcomes: unknown[] }) => void;
    let rejectSecondExecution!: (error: unknown) => void;
    const secondExecutionFinished = new Promise<{ outcomes: unknown[] }>(
      (resolve, reject) => {
        resolveSecondExecution = resolve;
        rejectSecondExecution = reject;
      },
    );
    const firstInput = {
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message('m1')],
      reserveNewTask: () => {
        void useCase()
          .execute({
            project,
            triageModel: 'model',
            criteriaText: 'criteria',
            messages: [message('m2')],
            reserveNewTask: () => true,
          })
          .then(resolveSecondExecution, rejectSecondExecution);
        return false;
      },
    };

    const firstResult = await useCase().execute(firstInput);
    const secondResult = await secondExecutionFinished;

    expect(firstResult.outcomes).toEqual([
      expect.objectContaining({
        messageKey: 'gmail:m1',
        outcome: 'rateLimited',
      }),
    ]);
    expect(secondResult.outcomes).toEqual([
      expect.objectContaining({
        messageKey: 'gmail:m2',
        outcome: 'taskCreated',
      }),
    ]);
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(processed).toEqual(new Set(['gmail:m2']));
  });

  it('waits for the created task comment before the later execution returns', async () => {
    const processed = new Set<string>();
    const triage = jest.fn(async ({ prompt }: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
          ([, messageId]) => ({
            messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          }),
        ),
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    let releaseCreate!: () => void;
    let createEntered!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      createEntered = resolve;
    });
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let createdTasks: Array<{ issueUrl: string; title: string }> = [];
    const createdTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/1',
      title: 'Matter task',
    };
    const createTask = jest.fn(async () => {
      createEntered();
      await createGate;
      createdTasks = [createdTask];
      return createdTask;
    });
    const commentOnTask = jest.fn(async () => undefined);
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: async () => [],
      searchOpenTasksRecordingConversation: async () => createdTasks,
      findTaskByExactTitleUpdatedSince: async () => null,
      commentOnTask,
      createTask,
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    };
    const useCase = () =>
      new ProcessInboundMessagesUseCase({
        triageRepository: { runTriage: triage },
        taskRepository,
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
      });
    const input = (inboundMessage: InboundMessage) => ({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [inboundMessage],
      reserveNewTask: () => true,
    });

    const firstExecution = useCase().execute(input(message('m1')));
    if (!(await signalWithinSeconds(createStarted))) {
      releaseCreate();
      throw new Error('task creation did not start within 3 seconds');
    }
    const secondExecution = useCase().execute(
      input(message('m2', { body: 'Matter update arrived again.' })),
    );
    releaseCreate();
    await secondExecution;
    await firstExecution;

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      createdTask.issueUrl,
      expect.any(String),
    );
    expect(processed).toEqual(
      new Set([
        'gmail:m1',
        'gmail:m2',
        'inbound-body-commented:gmail:m2:https://github.com/example-owner/example-tasks/issues/1',
      ]),
    );
  });

  it('creates one task and records all three overlapping messages', async () => {
    const processed = new Set<string>();
    const triage = jest.fn(async ({ prompt }: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
          ([, messageId]) => ({
            messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          }),
        ),
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    let releaseCreate!: () => void;
    let createEntered!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      createEntered = resolve;
    });
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const createdTasks: Array<{ issueUrl: string; title: string }> = [];
    const createTask = jest.fn(async () => {
      createEntered();
      await createGate;
      const createdTask = {
        issueUrl: 'https://github.com/example-owner/example-tasks/issues/1',
        title: 'Matter task',
      };
      createdTasks.push(createdTask);
      return createdTask;
    });
    const commentOnTask = jest.fn(async () => undefined);
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: async () => [],
      searchOpenTasksRecordingConversation: async () => createdTasks,
      findTaskByExactTitleUpdatedSince: async () => null,
      commentOnTask,
      createTask,
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    };
    const useCase = () =>
      new ProcessInboundMessagesUseCase({
        triageRepository: { runTriage: triage },
        taskRepository,
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
      });
    const input = (inboundMessage: InboundMessage) => ({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [inboundMessage],
      reserveNewTask: () => true,
    });

    const firstExecution = useCase().execute(input(message('m1')));
    if (!(await signalWithinSeconds(createStarted))) {
      releaseCreate();
      throw new Error('task creation did not start within 3 seconds');
    }
    const secondExecution = useCase().execute(
      input(message('m2', { body: 'Second matter update.' })),
    );
    const thirdExecution = useCase().execute(
      input(message('m3', { body: 'Third matter update.' })),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseCreate();

    const executions = await Promise.all(
      [firstExecution, secondExecution, thirdExecution].map(
        settleWithinSeconds,
      ),
    );
    expect(executions).not.toContain(settlementTimeout);
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledTimes(2);
    expect(processed).toEqual(
      new Set([
        'gmail:m1',
        'gmail:m2',
        'gmail:m3',
        'inbound-body-commented:gmail:m2:https://github.com/example-owner/example-tasks/issues/1',
        'inbound-body-commented:gmail:m3:https://github.com/example-owner/example-tasks/issues/1',
      ]),
    );
  });

  it('lets a third execution finish after a later comment fails', async () => {
    const processed = new Set<string>();
    const triage = jest.fn(async ({ prompt }: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
          ([, messageId]) => ({
            messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          }),
        ),
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    let releaseCreate!: () => void;
    let createEntered!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      createEntered = resolve;
    });
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const createdTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/1',
      title: 'Matter task',
    };
    let taskExists = false;
    const createTask = jest.fn(async () => {
      createEntered();
      await createGate;
      taskExists = true;
      return createdTask;
    });
    const commentOnTask = jest.fn(async (_issueUrl: string, body: string) => {
      if (body.includes('Second matter update.'))
        throw new Error('comment failed');
    });
    const errorSink = jest.fn();
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: async () => [],
      searchOpenTasksRecordingConversation: async () =>
        taskExists ? [createdTask] : [],
      findTaskByExactTitleUpdatedSince: async () => null,
      commentOnTask,
      createTask,
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    };
    const useCase = () =>
      new ProcessInboundMessagesUseCase({
        triageRepository: { runTriage: triage },
        taskRepository,
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
        errorSink,
      });
    const input = (inboundMessage: InboundMessage) => ({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [inboundMessage],
      reserveNewTask: () => true,
    });

    const firstExecution = useCase().execute(input(message('m1')));
    if (!(await signalWithinSeconds(createStarted))) {
      releaseCreate();
      throw new Error('task creation did not start within 3 seconds');
    }
    const secondExecution = useCase().execute(
      input(message('m2', { body: 'Second matter update.' })),
    );
    const thirdExecution = useCase().execute(
      input(message('m3', { body: 'Third matter update.' })),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseCreate();

    const [firstResult, secondResult, thirdResult] = await Promise.all([
      settleWithinSeconds(firstExecution),
      settleWithinSeconds(secondExecution),
      settleWithinSeconds(thirdExecution),
    ]);
    expect(firstResult).not.toBe(settlementTimeout);
    expect(secondResult).not.toBe(settlementTimeout);
    expect(thirdResult).not.toBe(settlementTimeout);
    expect(errorSink).toHaveBeenCalled();
  });
});
