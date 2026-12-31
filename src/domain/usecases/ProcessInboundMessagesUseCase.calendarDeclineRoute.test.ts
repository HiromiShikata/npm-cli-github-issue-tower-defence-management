import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundWorkNeedGateRepository } from './adapter-interfaces/InboundWorkNeedGateRepository';
import { InboundSearchRateLimitError } from '../services/inboundMessage/inboundSearchRateLimit';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'sample',
  taskRepository: 'sample-owner/sample-tasks',
  projectUrl: 'https://github.com/sample-owner/sample-tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const declineMessage = (
  messageId = 'calendar-decline:event-1:attendee@example.com',
  attendeeAddress = 'attendee@example.com',
): InboundMessage & { origin: 'calendarDecline' } => ({
  messageId,
  channel: 'gmail',
  conversationId: 'calendar-decline:event-1',
  senderAddress: attendeeAddress,
  senderDisplayName: null,
  sentAtIso: '2026-12-29T01:02:03Z',
  subject: 'Calendar decline: Sample meeting (2026-12-29T10:00:00Z)',
  body: [
    'Calendar decline for Sample meeting.',
    'Event time: 2026-12-29T10:00:00Z',
    'Event ID: event-1',
    `Attendee: ${attendeeAddress}`,
    'Display name: (no name)',
    'Comment: (no comment)',
  ].join('\n'),
  labelIds: [],
  isSentByMailbox: false,
  origin: 'calendarDecline',
});

const normalMessage = (): InboundMessage => ({
  messageId: 'normal-message-1',
  channel: 'gmail',
  conversationId: 'normal-conversation-1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-29T01:02:03Z',
  subject: 'Sample question',
  body: 'Sample question body.',
  labelIds: [],
  isSentByMailbox: false,
});

const matchingTask: CandidateTask = {
  issueUrl: 'https://github.com/sample-owner/sample-tasks/issues/11',
  title: 'Sample meeting follow-up',
  body: 'Conversation id: calendar-decline:event-1',
};
const unrelatedTask: CandidateTask = {
  issueUrl: 'https://github.com/sample-owner/sample-tasks/issues/12',
  title: 'Unrelated task',
  body: 'Conversation id: calendar-decline:event-2',
};
const digestTask: CandidateTask = {
  issueUrl: 'https://github.com/sample-owner/sample-tasks/issues/13',
  title: '連絡の記録（宛先なし） 2026-12-29',
  body: 'Conversation id: calendar-decline:event-1',
};
const createdTask: CandidateTask = {
  issueUrl: 'https://github.com/sample-owner/sample-tasks/issues/14',
  title: 'Created task',
};

const declineRoutingCases: Array<[string, CandidateTask[], CandidateTask[]]> = [
  ['no matching task', [], []],
  ['only a closed matching task', [], [unrelatedTask]],
  ['matching daily record task', [digestTask], [digestTask]],
];

type TriageJudgement = {
  messageId: string;
  category: 'action' | 'record' | 'ignore';
  candidateIssueUrl?: string | null;
};

type BatchItem = { message: InboundMessage; judgement: TriageJudgement };

type RunOptions = {
  candidates?: CandidateTask[];
  recordingTasks?: CandidateTask[];
  digest?: CandidateTask | null;
  processed?: Set<string>;
  triageError?: Error;
  recordingSearchError?: Error;
  createTask?: InboundTaskRepository['createTask'];
  reserveNewTask?: () => boolean;
  withoutWorkNeedGate?: boolean;
};

const runBatch = async (
  items: BatchItem[],
  {
    candidates = [],
    recordingTasks = [],
    digest = null,
    processed = new Set<string>(),
    triageError,
    recordingSearchError,
    createTask = jest.fn(async () => createdTask),
    reserveNewTask = () => true,
    withoutWorkNeedGate = false,
  }: RunOptions = {},
) => {
  const triage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => {
    if (triageError) throw triageError;
    return {
      rawText: JSON.stringify({
        judgements: items
          .filter(({ message }) => message.origin !== 'calendarDecline')
          .map(({ judgement }) => judgement),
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
      workNeeded: true,
      duty: 'sample',
      reason: 'sample',
    }),
    inputTokens: 1,
    outputTokens: 1,
    latencyMs: 0,
  }));
  const commentOnTask = jest.fn(async () => undefined);
  const findDigest = jest.fn(async () => digest);
  const markProcessed = jest.fn(async (keys: string[]) => {
    keys.forEach((key) => processed.add(key));
  });
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => candidates),
    searchOpenTasksRecordingConversation: jest.fn(async () => {
      if (recordingSearchError) throw recordingSearchError;
      return recordingTasks;
    }),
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
    workNeedGate: withoutWorkNeedGate
      ? undefined
      : {
          repository: { judge: gate },
          config: {
            model: 'gate-model',
            skillsDirectoryPath: '/unused-skills',
          },
          readDutiesText: () => 'sample: sample',
          decisionLog: { append: async () => undefined },
          skippedMessageLog: { append: async () => undefined },
        },
    skippedMessageLog: { append: async () => undefined },
  });
  const result = await useCase.execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: items.map(({ message }) => message),
    reserveNewTask,
  });
  return { result, triage, gate, commentOnTask, createTask, markProcessed };
};

describe('ProcessInboundMessagesUseCase calendar decline routing', () => {
  it('routes a decline to the matching open task without triage', async () => {
    const message = declineMessage();
    const fakes = await runBatch(
      [
        {
          message,
          judgement: {
            messageId: message.messageId,
            category: 'action',
            candidateIssueUrl: unrelatedTask.issueUrl,
          },
        },
      ],
      {
        candidates: [unrelatedTask, matchingTask],
        recordingTasks: [matchingTask],
      },
    );

    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.gate).not.toHaveBeenCalled();
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      matchingTask.issueUrl,
      expect.stringContaining(message.body),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it.each(declineRoutingCases)(
    'creates one task when there is %s',
    async (_caseName, candidates, recordingTasks) => {
      const fakes = await runBatch(
        [
          {
            message: declineMessage(),
            judgement: {
              messageId: declineMessage().messageId,
              category: 'record',
            },
          },
        ],
        { candidates, recordingTasks, digest: digestTask },
      );

      expect(fakes.triage).not.toHaveBeenCalled();
      expect(fakes.gate).not.toHaveBeenCalled();
      expect(fakes.createTask).toHaveBeenCalledTimes(1);
      expect(fakes.commentOnTask).not.toHaveBeenCalled();
    },
  );

  it('creates one task for two attendees and actions the second decline on it', async () => {
    const first = declineMessage();
    const second = declineMessage(
      'calendar-decline:event-1:second@example.com',
      'second@example.com',
    );
    const fakes = await runBatch([
      {
        message: first,
        judgement: { messageId: first.messageId, category: 'record' },
      },
      {
        message: second,
        judgement: { messageId: second.messageId, category: 'record' },
      },
    ]);

    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.gate).not.toHaveBeenCalled();
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      createdTask.issueUrl,
      expect.stringContaining(second.body),
    );
  });

  it('keeps the normal message triage payload and destination unchanged beside a decline', async () => {
    const normal = normalMessage();
    const judgement = {
      messageId: normal.messageId,
      category: 'record' as const,
      candidateIssueUrl: null,
    };
    const alone = await runBatch([{ message: normal, judgement }], {
      candidates: [digestTask],
      digest: digestTask,
      withoutWorkNeedGate: true,
    });
    const besideDecline = await runBatch(
      [
        {
          message: declineMessage(),
          judgement: { messageId: 'unused', category: 'record' },
        },
        { message: normal, judgement },
      ],
      {
        candidates: [digestTask],
        digest: digestTask,
        withoutWorkNeedGate: true,
      },
    );

    expect(besideDecline.triage).toHaveBeenCalledWith(
      alone.triage.mock.calls[0][0],
    );
    expect(besideDecline.result.outcomes).toContainEqual(
      alone.result.outcomes[0],
    );
    expect(besideDecline.commentOnTask.mock.calls).toEqual(
      alone.commentOnTask.mock.calls,
    );
    expect(besideDecline.createTask).toHaveBeenCalledTimes(1);
  });

  it('opens a new task for a work-needed normal record beside a decline', async () => {
    const normal = normalMessage();
    const fakes = await runBatch(
      [
        {
          message: declineMessage(),
          judgement: { messageId: 'unused', category: 'record' },
        },
        {
          message: normal,
          judgement: {
            messageId: normal.messageId,
            category: 'record',
            candidateIssueUrl: null,
          },
        },
      ],
      { candidates: [digestTask], digest: digestTask },
    );

    expect(fakes.createTask).toHaveBeenCalledTimes(2);
    expect(fakes.commentOnTask).not.toHaveBeenCalled();
  });

  it('delivers a decline when triage throws', async () => {
    const fakes = await runBatch(
      [
        {
          message: declineMessage(),
          judgement: {
            messageId: declineMessage().messageId,
            category: 'record',
          },
        },
      ],
      { triageError: new Error('triage failed') },
    );

    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.gate).not.toHaveBeenCalled();
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.result.outcomes[0]?.outcome).toBe('taskCreated');
  });

  it('retries a decline after createTask fails', async () => {
    const processed = new Set<string>();
    const message = declineMessage();
    const createTask = jest
      .fn<
        ReturnType<InboundTaskRepository['createTask']>,
        Parameters<InboundTaskRepository['createTask']>
      >()
      .mockRejectedValueOnce(new Error('create failed'))
      .mockResolvedValueOnce(createdTask);
    const first = await runBatch(
      [
        {
          message,
          judgement: { messageId: message.messageId, category: 'record' },
        },
      ],
      { processed, createTask },
    );
    const second = await runBatch(
      [
        {
          message,
          judgement: { messageId: message.messageId, category: 'record' },
        },
      ],
      { processed, createTask },
    );

    expect(first.result.outcomes[0]).toEqual({
      messageKey: 'gmail:calendar-decline:event-1:attendee@example.com',
      outcome: 'failed',
      reason: 'create failed',
    });
    expect(second.result.outcomes[0]?.outcome).toBe('taskCreated');
    expect(createTask).toHaveBeenCalledTimes(2);
  });

  it('does not save a failed decline and retries it', async () => {
    const processed = new Set<string>();
    const message = declineMessage();
    const createTask = jest
      .fn<
        ReturnType<InboundTaskRepository['createTask']>,
        Parameters<InboundTaskRepository['createTask']>
      >()
      .mockRejectedValueOnce(new Error('create failed'))
      .mockResolvedValueOnce(createdTask);
    const first = await runBatch(
      [
        {
          message,
          judgement: { messageId: message.messageId, category: 'record' },
        },
      ],
      { processed, createTask },
    );
    expect(first.result.outcomes[0]?.outcome).toBe('failed');
    expect(processed).not.toContain(`gmail:${message.messageId}`);

    const second = await runBatch(
      [
        {
          message,
          judgement: { messageId: message.messageId, category: 'record' },
        },
      ],
      { processed, createTask },
    );
    expect(second.result.outcomes[0]?.outcome).toBe('taskCreated');
    expect(processed).toContain(`gmail:${message.messageId}`);
  });

  it('does not save a search-rate-limited decline and retries it', async () => {
    const processed = new Set<string>();
    const message = declineMessage();
    const first = await runBatch(
      [
        {
          message,
          judgement: { messageId: message.messageId, category: 'record' },
        },
      ],
      {
        processed,
        recordingSearchError: new InboundSearchRateLimitError('limited', 10),
      },
    );
    expect(first.result.outcomes[0]?.outcome).toBe('searchRateLimited');
    expect(processed).not.toContain(`gmail:${message.messageId}`);

    const second = await runBatch(
      [
        {
          message,
          judgement: { messageId: message.messageId, category: 'record' },
        },
      ],
      { processed },
    );
    expect(second.result.outcomes[0]?.outcome).toBe('taskCreated');
    expect(processed).toContain(`gmail:${message.messageId}`);
  });

  it('does nothing for a processed decline read again', async () => {
    const message = declineMessage();
    const fakes = await runBatch(
      [
        {
          message,
          judgement: { messageId: message.messageId, category: 'record' },
        },
      ],
      { processed: new Set([`gmail:${message.messageId}`]) },
    );

    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.commentOnTask).not.toHaveBeenCalled();
    expect(fakes.result.outcomes).toEqual([]);
  });

  it('leaves a decline unprocessed when the new-task cap rejects it, then delivers it on the next read', async () => {
    const message = declineMessage();
    const messageKey = `gmail:${message.messageId}`;
    const processed = new Set<string>();
    const createTask = jest.fn(async () => createdTask);
    const judgement = {
      messageId: message.messageId,
      category: 'record' as const,
    };
    const capped = await runBatch([{ message, judgement }], {
      processed,
      createTask,
      reserveNewTask: () => false,
    });

    expect(capped.result.outcomes).toEqual([
      { messageKey, outcome: 'rateLimited' },
    ]);
    expect(processed.has(messageKey)).toBe(false);

    const retried = await runBatch([{ message, judgement }], {
      processed,
      createTask,
    });

    expect(retried.result.outcomes[0]?.outcome).toBe('taskCreated');
    expect(createTask).toHaveBeenCalledTimes(1);
  });
});
