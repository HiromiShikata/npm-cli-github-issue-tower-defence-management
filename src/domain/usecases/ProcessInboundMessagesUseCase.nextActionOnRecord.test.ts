import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundNextActionRepository } from './adapter-interfaces/InboundNextActionRepository';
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

const task: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/1',
  title: 'Existing task',
};
const createdTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/9',
  title: 'Created task',
};

const message = (
  messageId: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: `thread-${messageId}`,
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'SMS 090-1234-5678',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
  ...overrides,
});

type Fakes = {
  recordingSearch: jest.Mock;
  search: jest.Mock;
  anySearch: jest.Mock;
  comment: jest.Mock;
  createTask: jest.Mock;
  findTask: jest.Mock;
  markProcessed: jest.Mock;
  processed: Set<string>;
  triage: jest.Mock;
  clearNextAction: jest.Mock;
  errorSink: jest.Mock;
};

const fakesWith = (overrides: Partial<Fakes> = {}): Fakes => ({
  recordingSearch: jest.fn(async () => []),
  search: jest.fn(async () => []),
  anySearch: jest.fn(async () => []),
  comment: jest.fn(async () => undefined),
  createTask: jest.fn(async () => createdTask),
  findTask: jest.fn(async () => null),
  markProcessed: jest.fn(async () => undefined),
  processed: new Set<string>(),
  triage: jest.fn(async () => ({
    rawText: JSON.stringify({ judgements: [] }),
    inputTokens: 1,
    outputTokens: 1,
  })),
  clearNextAction: jest.fn(async () => true),
  errorSink: jest.fn(),
  ...overrides,
});

const useCaseWith = (fakes: Fakes, configureNextAction = true) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksMentioningAny: fakes.anySearch,
    searchOpenTasksRecordingConversation: fakes.recordingSearch,
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    taskRecordsConversation: async () => true,
    findTaskByExactTitleUpdatedSince: fakes.findTask,
    commentOnTask: fakes.comment,
    createTask: fakes.createTask,
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => fakes.processed.has(key),
    markProcessed: fakes.markProcessed,
  };
  const triageRepository: InboundTriageRepository = { runTriage: fakes.triage };
  const nextActionRepository: InboundNextActionRepository = {
    clearNextActionIfSet: fakes.clearNextAction,
  };
  return new ProcessInboundMessagesUseCase({
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    triageRepository,
    errorSink: fakes.errorSink,
    skippedMessageLog: { append: jest.fn(async () => undefined) },
    ...(configureNextAction ? { nextActionRepository } : {}),
  });
};

const run = (fakes: Fakes, configureNextAction = true) =>
  useCaseWith(fakes, configureNextAction).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [message('m1')],
    reserveNewTask: () => true,
  });

type TestTriageJudgement =
  | { category: 'ignore' }
  | {
      category: 'action';
      destination:
        { kind: 'newTask' } | { kind: 'existingTask'; issueUrl: string };
    }
  | {
      category: 'record';
      destination:
        | { kind: 'withoutDestination' }
        | { kind: 'existingTask'; issueUrl: string };
    };

const triageFor = (messageId: string, judgement: TestTriageJudgement) =>
  jest.fn(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId,
          ...(judgement.category === 'action' &&
          judgement.destination.kind === 'newTask'
            ? { category: judgement.category, candidateIssueUrl: 'new' }
            : judgement.category === 'record' &&
                judgement.destination.kind === 'withoutDestination'
              ? { category: judgement.category, candidateIssueUrl: null }
              : 'destination' in judgement &&
                  judgement.destination.kind === 'existingTask'
                ? {
                    category: judgement.category,
                    candidateIssueUrl: judgement.destination.issueUrl,
                  }
                : { category: judgement.category }),
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));

const threadMatchFakes = (category: 'action' | 'ignore') =>
  fakesWith({
    recordingSearch: jest.fn(async () => [task]),
    triage: triageFor(
      'm1',
      category === 'action'
        ? { category, destination: { kind: 'newTask' } }
        : { category },
    ),
  });

describe('ProcessInboundMessagesUseCase next action clearing', () => {
  it.each([
    ['threadMatchedWoken', 'action'],
    ['threadMatchedNotWoken', 'ignore'],
  ] as const)(
    'clears next action after a %s thread comment',
    async (_outcome, category) => {
      const fakes = threadMatchFakes(category);
      const events: string[] = [];
      fakes.comment.mockImplementation(async () => events.push('comment'));
      fakes.clearNextAction.mockImplementation(async () => {
        events.push('clear');
        return true;
      });

      const result = await run(fakes);

      expect(result.outcomes[0]?.outcome).toBe(_outcome);
      expect(fakes.clearNextAction).toHaveBeenCalledWith(task.issueUrl);
      expect(events).toEqual(['comment', 'clear']);
    },
  );

  it.each([
    ['actionOnExistingTask', 'action'],
    ['recorded', 'record'],
  ] as const)(
    'clears next action after a %s destination comment',
    async (_outcome, category) => {
      const fakes = fakesWith({
        search: jest.fn(async () => [task]),
        triage: triageFor('m1', {
          category,
          destination: { kind: 'existingTask', issueUrl: task.issueUrl },
        }),
      });
      const events: string[] = [];
      fakes.comment.mockImplementation(async () => events.push('comment'));
      fakes.clearNextAction.mockImplementation(async () => {
        events.push('clear');
        return true;
      });

      const result = await run(fakes);

      expect(result.outcomes[0]?.outcome).toBe(_outcome);
      expect(fakes.clearNextAction).toHaveBeenCalledWith(task.issueUrl);
      expect(events).toEqual(['comment', 'clear']);
    },
  );

  it.each([
    [
      'ignored',
      { category: 'record', destination: { kind: 'withoutDestination' } },
    ],
    ['taskCreated', { category: 'action', destination: { kind: 'newTask' } }],
  ] as const)(
    'does not clear next action for %s',
    async (_outcome, judgement) => {
      const fakes = fakesWith({ triage: triageFor('m1', judgement) });
      const result = await run(fakes);

      expect(result.outcomes[0]?.outcome).toBe(_outcome);
      expect(fakes.clearNextAction).not.toHaveBeenCalled();
    },
  );

  it('keeps the record outcome and reports a next-action clearing failure', async () => {
    const error = new Error('next action read-back failed');
    const fakes = threadMatchFakes('action');
    fakes.clearNextAction.mockRejectedValue(error);

    const result = await run(fakes);

    expect(result.outcomes[0]).toEqual({
      messageKey: 'gmail:m1',
      outcome: 'threadMatchedWoken',
      issueUrl: task.issueUrl,
      createdTask: false,
    });
    expect(fakes.errorSink).toHaveBeenCalledWith(error);
  });

  it('does not clear or throw when the next-action repository is not configured', async () => {
    const fakes = threadMatchFakes('action');

    await expect(run(fakes, false)).resolves.toMatchObject({
      outcomes: [{ outcome: 'threadMatchedWoken', issueUrl: task.issueUrl }],
    });
    expect(fakes.clearNextAction).not.toHaveBeenCalled();
  });
});
