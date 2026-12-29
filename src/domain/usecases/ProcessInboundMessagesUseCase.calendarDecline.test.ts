import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundWorkNeedGateRepository } from './adapter-interfaces/InboundWorkNeedGateRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/1',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const ordinaryTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/41',
  title: 'Quarterly Planning Sync follow-up',
};
const digestTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/42',
  title: '連絡の記録（宛先なし） 2026-12-29',
};
const createdTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/43',
  title: 'Created decline task',
};

const declineMessage = (): InboundMessage & { origin: 'calendarDecline' } =>
  Object.assign(
    {
      messageId: 'calendar-decline:event-1:alex.example@example.com',
      channel: 'gmail' as const,
      conversationId: 'calendar-decline:event-1',
      senderAddress: 'alex.example@example.com',
      senderDisplayName: 'Alex Morgan',
      sentAtIso: '2026-12-29T01:02:03Z',
      subject:
        'Calendar decline: Quarterly Planning Sync (2026-12-29T10:00:00Z)',
      body: 'Calendar decline for Quarterly Planning Sync.',
      labelIds: [],
      isSentByMailbox: false,
    },
    { origin: 'calendarDecline' as const },
  );

const normalMessage = (): InboundMessage => ({
  messageId: 'normal-message-1',
  channel: 'gmail',
  conversationId: 'normal-conversation-1',
  senderAddress: 'alex.example@example.com',
  senderDisplayName: 'Alex Morgan',
  sentAtIso: '2026-12-29T01:02:03Z',
  subject: 'Calendar decline: Quarterly Planning Sync (2026-12-29T10:00:00Z)',
  body: 'Calendar decline for Quarterly Planning Sync.',
  labelIds: [],
  isSentByMailbox: false,
});

type TriageJudgement = {
  messageId: string;
  category: 'action' | 'record' | 'ignore';
  destination?:
    | { kind: 'newTask' }
    | { kind: 'existingTask'; issueUrl: string }
    | { kind: 'withoutDestination' };
  candidateIssueUrl?: string | null;
  sameEventMessageId?: string;
};

type BatchItem = { message: InboundMessage; judgement: TriageJudgement };

type SharedRunOptions = {
  candidates?: CandidateTask[];
  recordingTasks?: CandidateTask[];
  digest?: CandidateTask | null;
  gateWorkNeeded?: boolean;
  processed?: Set<string>;
  triageError?: Error;
};

type RunOptions = SharedRunOptions & {
  message?: InboundMessage;
  judgement: TriageJudgement;
};

const triageWireJudgementOf = (judgement: TriageJudgement) => {
  if (judgement.sameEventMessageId !== undefined)
    return {
      messageId: judgement.messageId,
      category: judgement.category,
      sameEventMessageId: judgement.sameEventMessageId,
    };
  if (judgement.destination === undefined)
    return {
      messageId: judgement.messageId,
      category: judgement.category,
      candidateIssueUrl: judgement.candidateIssueUrl ?? null,
    };
  const candidateIssueUrl =
    judgement.destination.kind === 'existingTask'
      ? judgement.destination.issueUrl
      : judgement.category === 'action'
        ? 'new'
        : null;
  return {
    messageId: judgement.messageId,
    category: judgement.category,
    candidateIssueUrl,
  };
};

const runBatch = async (
  items: BatchItem[],
  {
    candidates = [],
    recordingTasks = [],
    digest = null,
    gateWorkNeeded = false,
    processed = new Set<string>(),
    triageError,
  }: SharedRunOptions,
) => {
  const triage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => {
    if (triageError) throw triageError;
    return {
      rawText: JSON.stringify({
        judgements: items.map(({ judgement }) =>
          triageWireJudgementOf(judgement),
        ),
      }),
      inputTokens: 1,
      outputTokens: 1,
    };
  });
  const gate = jest.fn<
    ReturnType<InboundWorkNeedGateRepository['judge']>,
    Parameters<InboundWorkNeedGateRepository['judge']>
  >(async () => ({
    text: JSON.stringify({
      workNeeded: gateWorkNeeded,
      duty: 'none',
      reason: 'No work needed',
    }),
    inputTokens: 1,
    outputTokens: 1,
    latencyMs: 0,
  }));
  const commentOnTask = jest.fn(async () => undefined);
  const createTask = jest.fn(async () => createdTask);
  const findDigest = jest.fn(async () => digest);
  const markProcessed = jest.fn(async (keys: string[]) => {
    keys.forEach((key) => processed.add(key));
  });
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => candidates),
    searchOpenTasksRecordingConversation: jest.fn(async () => recordingTasks),
    findTaskByExactTitleUpdatedSince: findDigest,
    commentOnTask,
    createTask,
  };
  const useCase = new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository: { runTriage: triage },
    processedStateRepository: {
      isProcessed: async (key) => processed.has(key),
      markProcessed,
    } satisfies InboundProcessedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    workNeedGate: {
      repository: { judge: gate },
      config: { model: 'gate-model', skillsDirectoryPath: '/unused-skills' },
      readDutiesText: () => 'none: no work',
      decisionLog: { append: async () => undefined },
      skippedMessageLog: { append: async () => undefined },
    },
  });
  const result = await useCase.execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: items.map(({ message }) => message),
    reserveNewTask: () => true,
  });
  return {
    result,
    triage,
    gate,
    commentOnTask,
    createTask,
    findDigest,
    markProcessed,
  };
};

const run = ({
  message = declineMessage(),
  judgement,
  ...options
}: RunOptions) => runBatch([{ message, judgement }], options);

const destination = (
  kind: 'newTask' | 'existingTask' | 'withoutDestination',
  issueUrl?: string,
): TriageJudgement['destination'] =>
  kind === 'existingTask'
    ? { kind, issueUrl: issueUrl ?? ordinaryTask.issueUrl }
    : { kind };

describe('ProcessInboundMessagesUseCase calendar declines', () => {
  it('creates a new task when the gate is false and triage records without a destination', async () => {
    const fakes = await run({
      judgement: {
        messageId: declineMessage().messageId,
        category: 'record',
        destination: destination('withoutDestination'),
      },
      candidates: [digestTask],
      digest: digestTask,
    });

    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      digestTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.result.outcomes[0]?.outcome).toBe('taskCreated');
  });

  it.each([
    ['record', 'actionOnExistingTask'],
    ['action', 'actionOnExistingTask'],
  ] as const)(
    'comments on an ordinary candidate for a %s decline judgement',
    async (category, expectedOutcome) => {
      const fakes = await run({
        judgement: {
          messageId: declineMessage().messageId,
          category,
          destination: destination('existingTask', ordinaryTask.issueUrl),
        },
        candidates: [ordinaryTask],
      });

      expect(fakes.commentOnTask).toHaveBeenCalledWith(
        ordinaryTask.issueUrl,
        expect.any(String),
      );
      expect(fakes.createTask).not.toHaveBeenCalled();
      expect(fakes.result.outcomes[0]?.outcome).toBe(expectedOutcome);
    },
  );

  it('creates a new task instead of silently ignoring a decline', async () => {
    const fakes = await run({
      judgement: { messageId: declineMessage().messageId, category: 'ignore' },
      candidates: [ordinaryTask],
    });

    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).not.toHaveBeenCalled();
    expect(fakes.result.outcomes[0]?.outcome).toBe('taskCreated');
  });

  it('does not route a triage-selected daily digest candidate', async () => {
    const fakes = await run({
      judgement: {
        messageId: declineMessage().messageId,
        category: 'record',
        destination: destination('existingTask', digestTask.issueUrl),
      },
      candidates: [digestTask],
    });

    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      digestTask.issueUrl,
      expect.any(String),
    );
  });

  it('triages even when a task already records the decline conversation', async () => {
    const fakes = await run({
      judgement: {
        messageId: declineMessage().messageId,
        category: 'action',
        destination: destination('existingTask', ordinaryTask.issueUrl),
      },
      candidates: [ordinaryTask],
      recordingTasks: [ordinaryTask],
    });

    expect(fakes.triage).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      ordinaryTask.issueUrl,
      expect.any(String),
    );
  });

  it('creates a new task after the recording-conversation search when triage has no destination', async () => {
    const fakes = await run({
      judgement: {
        messageId: declineMessage().messageId,
        category: 'record',
        destination: destination('withoutDestination'),
      },
      recordingTasks: [ordinaryTask],
    });

    expect(fakes.triage).toHaveBeenCalledTimes(1);
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
  });

  it('creates a new task for an action without a destination', async () => {
    const fakes = await run({
      judgement: {
        messageId: declineMessage().messageId,
        category: 'action',
        destination: destination('withoutDestination'),
      },
    });

    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.result.outcomes[0]?.outcome).toBe('taskCreated');
  });

  it('creates a new task when no candidate task exists', async () => {
    const fakes = await run({
      judgement: {
        messageId: declineMessage().messageId,
        category: 'record',
        destination: destination('withoutDestination'),
      },
    });

    expect(fakes.createTask).toHaveBeenCalledTimes(1);
  });

  it('keeps the current digest path for a normal message without decline origin', async () => {
    const fakes = await run({
      message: normalMessage(),
      judgement: {
        messageId: 'normal-message-1',
        category: 'record',
        candidateIssueUrl: null,
      },
      digest: digestTask,
    });

    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      digestTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('keeps a decline origin after a pending-record JSON round trip and parse', async () => {
    const { parseInboundMessages } =
      await import('../services/inboundMessage/inboundMessagesParse');
    const reloaded = parseInboundMessages(
      JSON.parse(JSON.stringify([declineMessage()])),
    )[0];
    const fakes = await run({
      message: reloaded,
      judgement: {
        messageId: declineMessage().messageId,
        category: 'record',
        destination: destination('withoutDestination'),
      },
    });

    expect(fakes.createTask).toHaveBeenCalledTimes(1);
  });

  it('leaves a decline unprocessed when triage fails', async () => {
    const processed = new Set<string>();
    const fakes = await run({
      processed,
      triageError: new Error('triage failed'),
      judgement: {
        messageId: declineMessage().messageId,
        category: 'action',
        destination: destination('newTask'),
      },
    });

    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(processed).toEqual(new Set());
    expect(fakes.result.outcomes).toEqual([
      {
        messageKey: `gmail:${declineMessage().messageId}`,
        outcome: 'failed',
        reason: 'triage failed',
      },
    ]);
  });

  it('does not act twice when the same decline is repeated in one batch', async () => {
    const processed = new Set<string>();
    const fakes = await run({
      processed,
      message: declineMessage(),
      judgement: {
        messageId: declineMessage().messageId,
        category: 'action',
        destination: destination('newTask'),
      },
    });
    const useCase = fakes;

    expect(useCase.createTask).toHaveBeenCalledTimes(1);
    expect(useCase.markProcessed).toHaveBeenCalledWith([
      `gmail:${declineMessage().messageId}`,
    ]);
  });

  it('routes a second decline of the same meeting in one batch as an action to the task the first decline created', async () => {
    const firstDecline = declineMessage();
    const secondDecline: InboundMessage & { origin: 'calendarDecline' } = {
      ...declineMessage(),
      messageId: 'calendar-decline:event-1:sam.example@example.com',
      senderAddress: 'sam.example@example.com',
      senderDisplayName: 'Sam Lee',
    };
    const fakes = await runBatch(
      [
        {
          message: firstDecline,
          judgement: {
            messageId: firstDecline.messageId,
            category: 'action',
            destination: destination('newTask'),
          },
        },
        {
          message: secondDecline,
          judgement: {
            messageId: secondDecline.messageId,
            category: 'record',
            sameEventMessageId: firstDecline.messageId,
          },
        },
      ],
      {},
    );

    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      createdTask.issueUrl,
      expect.stringContaining(secondDecline.body),
    );
    expect(
      fakes.result.outcomes.find(
        ({ messageKey }) => messageKey === `gmail:${firstDecline.messageId}`,
      )?.outcome,
    ).toBe('taskCreated');
    expect(
      fakes.result.outcomes.find(
        ({ messageKey }) => messageKey === `gmail:${secondDecline.messageId}`,
      )?.outcome,
    ).toBe('actionOnExistingTask');
  });
});
