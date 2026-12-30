import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: ['skip'],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const message = (
  messageId: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: `thread-${messageId}`,
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-24T00:00:00Z',
  subject: `subject-${messageId}`,
  body: `body-${messageId}`,
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
  ...overrides,
});

const task: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/1',
  title: 'Existing task',
};

type StageTiming = {
  triageStartedAtIso: string | null;
  triageEndedAtIso: string | null;
  githubWrittenAtIso: string | null;
};

const execute = async (messages: InboundMessage[]) => {
  const processed = new Set<string>();
  const triage = jest.fn(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: 'message-action',
          category: 'action',
          candidateIssueUrl: 'new',
        },
        {
          messageId: 'message-ignore',
          category: 'ignore',
          candidateIssueUrl: null,
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => task),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => processed.has(key),
    markProcessed: jest.fn(async (keys: string[]) => {
      keys.forEach((key) => processed.add(key));
    }),
  };
  let clockTick = 0;
  const clock = () => new Date(`2026-12-24T03:00:0${++clockTick}Z`);
  const timings = new Map<string, StageTiming>();
  const timingFor = (messageKey: string): StageTiming => {
    const existing = timings.get(messageKey);
    if (existing !== undefined) return existing;
    const timing: StageTiming = {
      triageStartedAtIso: null,
      triageEndedAtIso: null,
      githubWrittenAtIso: null,
    };
    timings.set(messageKey, timing);
    return timing;
  };
  messages.forEach((inboundMessage) => {
    timingFor(`${inboundMessage.channel}:${inboundMessage.messageId}`);
  });
  const useCase = new ProcessInboundMessagesUseCase({
    triageRepository: { runTriage: triage } satisfies InboundTriageRepository,
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  });

  const result = await useCase.execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages,
    reserveNewTask: () => true,
    onTriageStarted: (messageKeys) => {
      const timestamp = clock().toISOString();
      messageKeys.forEach((messageKey) => {
        timingFor(messageKey).triageStartedAtIso = timestamp;
      });
    },
    onTriageEnded: (messageKeys) => {
      const timestamp = clock().toISOString();
      messageKeys.forEach((messageKey) => {
        timingFor(messageKey).triageEndedAtIso = timestamp;
      });
    },
    onGithubWritten: (messageKey) => {
      timingFor(messageKey).githubWrittenAtIso = clock().toISOString();
    },
  });

  return { result, timings, triage };
};

describe('ProcessInboundMessagesUseCase stage timing', () => {
  it('reports triage and GitHub write times for each message', async () => {
    const messages = [
      message('message-skipped', { labelIds: ['skip'] }),
      message('message-action'),
      message('message-ignore'),
    ];
    const { result, timings, triage } = await execute(messages);

    expect(triage).toHaveBeenCalledTimes(1);
    expect(result.outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          messageKey: 'gmail:message-action',
          outcome: 'taskCreated',
        }),
        expect.objectContaining({
          messageKey: 'gmail:message-ignore',
          outcome: 'ignored',
        }),
      ]),
    );
    expect([...timings.entries()]).toEqual([
      [
        'gmail:message-skipped',
        {
          triageStartedAtIso: null,
          triageEndedAtIso: null,
          githubWrittenAtIso: null,
        },
      ],
      [
        'gmail:message-action',
        {
          triageStartedAtIso: '2026-12-24T03:00:01.000Z',
          triageEndedAtIso: '2026-12-24T03:00:02.000Z',
          githubWrittenAtIso: '2026-12-24T03:00:03.000Z',
        },
      ],
      [
        'gmail:message-ignore',
        {
          triageStartedAtIso: '2026-12-24T03:00:01.000Z',
          triageEndedAtIso: '2026-12-24T03:00:02.000Z',
          githubWrittenAtIso: null,
        },
      ],
    ]);
  });

  it('keeps each message GitHub write time across overlapping process calls', async () => {
    const firstMessage = message('message-first');
    const secondMessage = message('message-second');
    const processed = new Set<string>();
    const triage = jest.fn(
      async (): Promise<
        Awaited<ReturnType<InboundTriageRepository['runTriage']>>
      > => {
        const callNumber = triage.mock.calls.length;
        const messageId =
          callNumber === 1 ? firstMessage.messageId : secondMessage.messageId;
        return {
          rawText: JSON.stringify({
            judgements: [
              { messageId, category: 'action', candidateIssueUrl: 'new' },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        };
      },
    );
    let firstCreateTaskStartedResolve: (() => void) | undefined;
    const firstCreateTaskStarted = new Promise<void>((resolve) => {
      firstCreateTaskStartedResolve = resolve;
    });
    let createTaskCallNumber = 0;
    let firstCreateTaskResolve: ((result: CandidateTask) => void) | undefined;
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(async () => undefined),
      createTask: jest.fn(async () => {
        createTaskCallNumber += 1;
        if (createTaskCallNumber === 1) {
          firstCreateTaskStartedResolve?.();
          return new Promise<CandidateTask>((resolve) => {
            firstCreateTaskResolve = resolve;
          });
        }
        return task;
      }),
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: jest.fn(async (keys: string[]) => {
        keys.forEach((key) => processed.add(key));
      }),
    };
    let clockTick = 0;
    const clock = () => new Date(`2026-12-24T03:00:0${++clockTick}Z`);
    const timings = new Map<string, StageTiming>();
    const timingFor = (messageKey: string): StageTiming => {
      const existing = timings.get(messageKey);
      if (existing !== undefined) return existing;
      const timing: StageTiming = {
        triageStartedAtIso: null,
        triageEndedAtIso: null,
        githubWrittenAtIso: null,
      };
      timings.set(messageKey, timing);
      return timing;
    };
    [firstMessage, secondMessage].forEach((inboundMessage) => {
      timingFor(`${inboundMessage.channel}:${inboundMessage.messageId}`);
    });
    const useCase = new ProcessInboundMessagesUseCase({
      triageRepository: { runTriage: triage } satisfies InboundTriageRepository,
      taskRepository,
      processedStateRepository,
      clock,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      skippedMessageLog: { append: jest.fn(async () => undefined) },
    });
    const execute = (inboundMessage: InboundMessage) =>
      useCase.execute({
        project,
        triageModel: 'triage-model',
        criteriaText: 'criteria',
        messages: [inboundMessage],
        reserveNewTask: () => true,
        onTriageStarted: (messageKeys) => {
          const timestamp = clock().toISOString();
          messageKeys.forEach((messageKey) => {
            timingFor(messageKey).triageStartedAtIso = timestamp;
          });
        },
        onTriageEnded: (messageKeys) => {
          const timestamp = clock().toISOString();
          messageKeys.forEach((messageKey) => {
            timingFor(messageKey).triageEndedAtIso = timestamp;
          });
        },
        onGithubWritten: (messageKey) => {
          timingFor(messageKey).githubWrittenAtIso = clock().toISOString();
        },
      });

    const firstExecution = execute(firstMessage);
    await firstCreateTaskStarted;
    const secondExecution = execute(secondMessage);
    await secondExecution;
    firstCreateTaskResolve?.(task);
    await firstExecution;

    expect(timings).toEqual(
      new Map([
        [
          'gmail:message-first',
          {
            triageStartedAtIso: '2026-12-24T03:00:01.000Z',
            triageEndedAtIso: '2026-12-24T03:00:02.000Z',
            githubWrittenAtIso: '2026-12-24T03:00:06.000Z',
          },
        ],
        [
          'gmail:message-second',
          {
            triageStartedAtIso: '2026-12-24T03:00:03.000Z',
            triageEndedAtIso: '2026-12-24T03:00:04.000Z',
            githubWrittenAtIso: '2026-12-24T03:00:05.000Z',
          },
        ],
      ]),
    );
  });
});
