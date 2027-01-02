import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundWorkNeedGateRepository } from './adapter-interfaces/InboundWorkNeedGateRepository';
import type {
  InboundWorkNeedGateDecisionRecord,
  InboundWorkNeedGateSkippedMessageRecord,
} from './adapter-interfaces/InboundWorkNeedGateDecisionLog';
import {
  ProcessInboundMessagesUseCase,
  type ProcessInboundMessagesDependencies,
} from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
};

const issueUrl = 'https://github.com/example-owner/example-tasks/issues/9';
const existingTask: CandidateTask = {
  issueUrl,
  title: 'Existing task',
  body: [
    'Created from an inbound message by the inbound message ingest.',
    'Channel: gmail',
    'Conversation id: conversation-m1',
  ].join('\n'),
};

const message = (isSentByMailbox = false): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'conversation-m1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00.000Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox,
});

type Fakes = {
  triage: jest.MockedFunction<InboundTriageRepository['runTriage']>;
  gate: jest.MockedFunction<InboundWorkNeedGateRepository['judge']>;
  createTask: jest.MockedFunction<InboundTaskRepository['createTask']>;
  commentOnTask: jest.MockedFunction<InboundTaskRepository['commentOnTask']>;
  searchRecording: jest.MockedFunction<
    InboundTaskRepository['searchOpenTasksRecordingConversation']
  >;
  decisionRecords: InboundWorkNeedGateDecisionRecord[];
  skippedRecords: InboundWorkNeedGateSkippedMessageRecord[];
  processed: Set<string>;
};

const fakesWith = (input: {
  category: 'action' | 'record' | 'ignore';
  gateWorkNeeded?: boolean;
  gateError?: Error;
  existingTask?: boolean;
  triageCandidateIssueUrl?: string;
}): Fakes => {
  const processed = new Set<string>();
  const decisionRecords: InboundWorkNeedGateDecisionRecord[] = [];
  const skippedRecords: InboundWorkNeedGateSkippedMessageRecord[] = [];
  const triage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: 'm1',
          category: input.category,
          candidateIssueUrl:
            input.triageCandidateIssueUrl ??
            (input.category === 'record' && input.existingTask
              ? issueUrl
              : input.category === 'record'
                ? 'none'
                : 'new'),
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const gate = jest.fn<
    ReturnType<InboundWorkNeedGateRepository['judge']>,
    Parameters<InboundWorkNeedGateRepository['judge']>
  >(async () => {
    if (input.gateError) throw input.gateError;
    return {
      text: JSON.stringify({
        workNeeded: input.gateWorkNeeded ?? true,
        duty: 'duty',
        reason: 'reason',
        category: input.category,
      }),
      inputTokens: 1,
      outputTokens: 1,
      latencyMs: 0,
    };
  });
  const createTask = jest.fn<
    ReturnType<InboundTaskRepository['createTask']>,
    Parameters<InboundTaskRepository['createTask']>
  >(async () => ({ issueUrl, title: 'Created task' }));
  const commentOnTask = jest.fn<
    ReturnType<InboundTaskRepository['commentOnTask']>,
    Parameters<InboundTaskRepository['commentOnTask']>
  >(async () => undefined);
  const searchRecording = jest.fn<
    ReturnType<InboundTaskRepository['searchOpenTasksRecordingConversation']>,
    Parameters<InboundTaskRepository['searchOpenTasksRecordingConversation']>
  >(async () => (input.existingTask ? [existingTask] : []));
  return {
    triage,
    gate,
    createTask,
    commentOnTask,
    searchRecording,
    decisionRecords,
    skippedRecords,
    processed,
  };
};

const useCaseWith = (fakes: Fakes, withGate: boolean) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: fakes.searchRecording,
    searchOpenTasksRecordingSender: jest.fn(async () => []),
    searchOpenTasksRecordingCounterpartyKeys: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    taskRecordsConversation: jest.fn(async () => true),
    commentOnTask: fakes.commentOnTask,
    createTask: fakes.createTask,
  };
  const dependencies: ProcessInboundMessagesDependencies = {
    triageRepository: { runTriage: fakes.triage },
    taskRepository,
    processedStateRepository: {
      isProcessed: async (key) => fakes.processed.has(key),
      markProcessed: jest.fn(async (keys: string[]) => {
        keys.forEach((key) => fakes.processed.add(key));
      }),
    },
    threadIdOfRfcMessageId: async () => null,
    ...(withGate
      ? {
          workNeedGate: {
            repository: { judge: fakes.gate },
            config: { model: 'model', skillsDirectoryPath: '/unused' },
            readDutiesText: () => 'duty: description',
            decisionLog: {
              append: async (record: InboundWorkNeedGateDecisionRecord) =>
                fakes.decisionRecords.push(record),
            },
          },
        }
      : {}),
    skippedMessageLog: {
      append: async (record: InboundWorkNeedGateSkippedMessageRecord) =>
        fakes.skippedRecords.push(record),
    },
  } satisfies ProcessInboundMessagesDependencies;
  return new ProcessInboundMessagesUseCase(dependencies);
};

const run = async (
  fakes: Fakes,
  options: { withGate: boolean; isSentByMailbox?: boolean },
) =>
  useCaseWith(fakes, options.withGate).execute({
    project,
    triageModel: 'model',
    criteriaText: 'criteria',
    messages: [message(options.isSentByMailbox ?? false)],
    reserveNewTask: () => true,
  });

const outcomeOf = (result: Awaited<ReturnType<typeof run>>) =>
  result.outcomes[0];

describe('ProcessInboundMessagesUseCase work-needed messages are not discarded', () => {
  it('creates a task for gate-true triage ignore without a destination', async () => {
    const fakes = fakesWith({ category: 'ignore', gateWorkNeeded: true });
    const result = await run(fakes, { withGate: true });
    const outcome = outcomeOf(result);
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(outcome.outcome).not.toBe('ignored');
    expect(outcome).toHaveProperty('triageCategoryBeforeWorkNeed', 'ignore');
  });

  it('wakes the open same-conversation task for gate-true triage ignore', async () => {
    const fakes = fakesWith({
      category: 'ignore',
      gateWorkNeeded: true,
      existingTask: true,
    });
    const result = await run(fakes, { withGate: true });
    const outcome = outcomeOf(result);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.commentOnTask).toHaveBeenCalled();
    expect(outcome.outcome).not.toBe('ignored');
    expect(outcome).toHaveProperty('issueUrl', issueUrl);
    expect(outcome).toHaveProperty('triageCategoryBeforeWorkNeed', 'ignore');
  });

  it('creates a task for gate-true triage record without a destination', async () => {
    const fakes = fakesWith({ category: 'record', gateWorkNeeded: true });
    const result = await run(fakes, { withGate: true });
    const outcome = outcomeOf(result);
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(outcome.outcome).not.toBe('ignored');
    expect(outcome).toHaveProperty('triageCategoryBeforeWorkNeed', 'record');
  });

  it('records gate-true triage record on its existing destination task', async () => {
    const fakes = fakesWith({
      category: 'record',
      gateWorkNeeded: true,
      existingTask: true,
    });
    const result = await run(fakes, { withGate: true });
    const outcome = outcomeOf(result);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.commentOnTask).toHaveBeenCalled();
    expect(outcome.outcome).not.toBe('ignored');
    expect(outcome).toHaveProperty('issueUrl', issueUrl);
    expect(outcome).not.toHaveProperty('triageCategoryBeforeWorkNeed');
  });

  it('records gate-true triage record without a destination on the linked open task', async () => {
    const fakes = fakesWith({
      category: 'record',
      gateWorkNeeded: true,
      existingTask: true,
      triageCandidateIssueUrl: 'none',
    });
    const result = await run(fakes, { withGate: true });
    const outcome = outcomeOf(result);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.commentOnTask).toHaveBeenCalled();
    expect(outcome.outcome).not.toBe('ignored');
    expect(outcome).toHaveProperty('issueUrl', issueUrl);
    expect(outcome).not.toHaveProperty('triageCategoryBeforeWorkNeed');
    expect(outcome.triageCategoryBeforeWorkNeed).toBeUndefined();
  });

  it('keeps gate-true triage action unchanged', async () => {
    const fakes = fakesWith({ category: 'action', gateWorkNeeded: true });
    const result = await run(fakes, { withGate: true });
    const outcome = outcomeOf(result);
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(outcome.outcome).toBe('taskCreated');
    expect(outcome).not.toHaveProperty('triageCategoryBeforeWorkNeed');
  });

  it('discards gate-false triage ignore', async () => {
    const fakes = fakesWith({ category: 'ignore', gateWorkNeeded: false });
    const result = await run(fakes, { withGate: true });
    expect(outcomeOf(result).outcome).toBe('ignored');
    expect(fakes.skippedRecords).toHaveLength(1);
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('discards triage ignore without a work-need gate', async () => {
    const fakes = fakesWith({ category: 'ignore' });
    const result = await run(fakes, { withGate: false });
    expect(outcomeOf(result).outcome).toBe('ignored');
    expect(fakes.gate).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('discards triage ignore when the work-need gate fails', async () => {
    const fakes = fakesWith({
      category: 'ignore',
      gateError: new Error('gate failed'),
    });
    const result = await run(fakes, { withGate: true });
    expect(outcomeOf(result).outcome).toBe('ignored');
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.gate).toHaveBeenCalledTimes(2);
  });

  it('does not use the gate for an owner-side triage ignore', async () => {
    const fakes = fakesWith({ category: 'ignore', gateWorkNeeded: true });
    const result = await run(fakes, {
      withGate: true,
      isSentByMailbox: true,
    });
    expect(outcomeOf(result).outcome).toBe('skipped');
    expect(fakes.gate).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
  });
});
