import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundWorkNeedGateRepository } from './adapter-interfaces/InboundWorkNeedGateRepository';
import type {
  InboundWorkNeedGateDecisionLog,
  InboundWorkNeedGateSkippedMessageRecord,
} from './adapter-interfaces/InboundWorkNeedGateDecisionLog';
import {
  ProcessInboundMessagesUseCase,
  type ProcessInboundMessagesDependencies,
} from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-org/example-tasks',
  projectUrl: 'https://github.com/users/example-org/projects/7',
  criteriaFilePath: 'criteria.md',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
};

const message = (messageId: string): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: `conversation-${messageId}`,
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00.000Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
});

type Scenario =
  | 'gateIgnored'
  | 'gateRecorded'
  | 'triageRecordWithoutDestination'
  | 'triageIgnoreWithoutDestination';

const makeUseCase = (scenario: Scenario, includeSkippedMessageLog = true) => {
  const processed = new Set<string>();
  const skipped: InboundWorkNeedGateSkippedMessageRecord[] = [];
  const errors: unknown[] = [];
  const append = jest.fn(
    async (record: InboundWorkNeedGateSkippedMessageRecord) => {
      skipped.push(record);
    },
  );
  const createTask = jest.fn<
    ReturnType<InboundTaskRepository['createTask']>,
    Parameters<InboundTaskRepository['createTask']>
  >(async () => ({
    issueUrl: 'https://github.com/example-org/example-tasks/issues/9',
    title: 'created',
  }));
  const commentOnTask = jest.fn<
    ReturnType<InboundTaskRepository['commentOnTask']>,
    Parameters<InboundTaskRepository['commentOnTask']>
  >(async () => undefined);
  const triage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: 'm1',
          category:
            scenario === 'triageIgnoreWithoutDestination' ? 'ignore' : 'record',
          candidateIssueUrl: null,
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const gate = jest.fn<
    ReturnType<InboundWorkNeedGateRepository['judge']>,
    Parameters<InboundWorkNeedGateRepository['judge']>
  >(async () => ({
    text: JSON.stringify({
      workNeeded: false,
      duty: 'none',
      reason: 'none',
      category: scenario === 'gateIgnored' ? 'ignore' : 'record',
    }),
    inputTokens: 1,
    outputTokens: 1,
    latencyMs: 0,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksRecordingSender: jest.fn(async () => []),
    searchOpenTasksRecordingCounterpartyKeys: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask,
  };
  const dependencies: ProcessInboundMessagesDependencies = {
    triageRepository: { runTriage: triage },
    taskRepository,
    processedStateRepository: {
      isProcessed: async (key) => processed.has(key),
      markProcessed: jest.fn(async (keys: string[]) => {
        keys.forEach((key) => processed.add(key));
      }),
    },
    threadIdOfRfcMessageId: async () => null,
    errorSink: (error) => errors.push(error),
    ...(includeSkippedMessageLog ? { skippedMessageLog: { append } } : {}),
    ...(scenario === 'triageRecordWithoutDestination' ||
    scenario === 'triageIgnoreWithoutDestination'
      ? {}
      : {
          workNeedGate: {
            repository: { judge: gate },
            config: { model: 'opus', skillsDirectoryPath: '/unused' },
            readDutiesText: () => 'duty: description',
            decisionLog: {
              append: jest.fn<
                ReturnType<InboundWorkNeedGateDecisionLog['append']>,
                Parameters<InboundWorkNeedGateDecisionLog['append']>
              >(async () => undefined),
            },
          },
        }),
  };
  return {
    useCase: new ProcessInboundMessagesUseCase(dependencies),
    append,
    skipped,
    errors,
    createTask,
    commentOnTask,
    processed,
    run: () =>
      new ProcessInboundMessagesUseCase(dependencies).execute({
        project,
        triageModel: 'haiku',
        criteriaText: 'criteria',
        messages: [message('m1')],
        reserveNewTask: () => true,
      }),
  };
};

describe('ProcessInboundMessagesUseCase no-action skipped-message log', () => {
  it.each([
    ['gate record with no counterparty task', 'gateRecorded'],
    ['gate ignore with no counterparty task', 'gateIgnored'],
    [
      'triage record without destination with no gate',
      'triageRecordWithoutDestination',
    ],
    [
      'triage ignore without destination with no gate',
      'triageIgnoreWithoutDestination',
    ],
  ] as const)(
    'logs and processes %s without writing an issue',
    async (_name, scenario) => {
      const fakes = makeUseCase(scenario);
      const result = await fakes.run();
      expect(result.outcomes).toEqual([
        { messageKey: 'gmail:m1', outcome: 'ignored' },
      ]);
      expect(fakes.createTask).not.toHaveBeenCalled();
      expect(fakes.commentOnTask).not.toHaveBeenCalled();
      expect(fakes.skipped).toEqual([
        {
          messageId: 'm1',
          sender: 'sender@example.com',
          subject: 'subject',
          receivedAt: '2026-12-13T00:00:00.000Z',
          reason: scenario,
        },
      ]);
      expect(fakes.processed).toEqual(new Set(['gmail:m1']));
    },
  );

  it.each([
    ['gate record without the skipped-message log', 'gateRecorded'],
    ['gate ignore without the skipped-message log', 'gateIgnored'],
    [
      'triage record without the skipped-message log',
      'triageRecordWithoutDestination',
    ],
  ] as const)(
    'reports the missing skipped-message log and does not process %s',
    async (_name, scenario) => {
      const fakes = makeUseCase(scenario, false);

      const result = await fakes.run();

      expect(result.outcomes).toEqual([
        {
          messageKey: 'gmail:m1',
          outcome: 'failed',
          reason: 'skippedMessageLog is not configured',
        },
      ]);
      expect(fakes.errors).toEqual([
        new Error('skippedMessageLog is not configured'),
      ]);
      expect(fakes.createTask).not.toHaveBeenCalled();
      expect(fakes.commentOnTask).not.toHaveBeenCalled();
      expect(fakes.processed).toEqual(new Set());
    },
  );

  it.each([
    ['gate record append failure', 'gateRecorded'],
    ['triage record append failure', 'triageRecordWithoutDestination'],
  ] as const)(
    'retries %s without writing or marking the message',
    async (_name, scenario) => {
      const fakes = makeUseCase(scenario);
      fakes.append.mockRejectedValueOnce(new Error('append failed'));
      const first = await fakes.run();
      expect(first.outcomes).toEqual([
        { messageKey: 'gmail:m1', outcome: 'failed', reason: 'append failed' },
      ]);
      expect(fakes.errors).toEqual([new Error('append failed')]);
      expect(fakes.createTask).not.toHaveBeenCalled();
      expect(fakes.commentOnTask).not.toHaveBeenCalled();
      expect(fakes.processed).toEqual(new Set());

      const second = await fakes.run();
      expect(second.outcomes).toEqual([
        { messageKey: 'gmail:m1', outcome: 'ignored' },
      ]);
      expect(fakes.append).toHaveBeenCalledTimes(2);
      expect(fakes.skipped).toHaveLength(1);
      expect(fakes.processed).toEqual(new Set(['gmail:m1']));
    },
  );
});
