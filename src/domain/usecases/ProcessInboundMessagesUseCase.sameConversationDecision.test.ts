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
  taskRepository: 'example-org/example-tasks',
  projectUrl: 'https://github.com/orgs/example-org/projects/1',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 10,
};

const issueUrl = 'https://github.com/example-org/example-tasks/issues/51';

const message = (input: {
  messageId: string;
  senderAddress?: string;
  conversationId?: string;
  body?: string;
}): InboundMessage => ({
  messageId: input.messageId,
  channel: 'gmail',
  conversationId: input.conversationId ?? 'thread-a',
  senderAddress: input.senderAddress ?? 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-25T00:00:00Z',
  subject: 'Notice',
  body: input.body ?? `Notice body of ${input.messageId}.`,
  labelIds: [],
  isSentByMailbox: false,
});

const inboundTaskBody = (input: {
  senderAddress?: string;
  conversationId?: string;
  extra?: string;
}): string =>
  [
    'Created from an inbound message by the inbound message ingest.',
    '',
    ...(input.senderAddress ? [`Sender: ${input.senderAddress}`] : []),
    'Sent at (UTC): 2026-12-25T00:00:00Z',
    'Channel: gmail',
    `Conversation id: ${input.conversationId ?? 'thread-a'}`,
    'Subject: Notice',
    '',
    input.extra ?? 'Earlier notice body.',
  ].join('\n');

const openTask = (body: string): CandidateTask => ({
  issueUrl,
  title: 'Earlier notice task',
  body,
});

const repositoryOf = (input: {
  createTask: jest.Mock;
  commentOnTask: jest.Mock;
  searchOpenTasksCreatedFromInboundSince?: jest.Mock;
  searchOpenTasksMentioning?: jest.Mock;
}): InboundTaskRepository => ({
  searchOpenTasksMentioning:
    input.searchOpenTasksMentioning ?? jest.fn(async () => []),
  searchOpenTasksRecordingConversation: jest.fn(async () => []),
  findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
  commentOnTask: input.commentOnTask,
  createTask: input.createTask,
  searchOpenTasksCreatedFromInboundSince:
    input.searchOpenTasksCreatedFromInboundSince ??
    jest.fn(async () => ({ tasks: [], commentLookupFailures: [] })),
});

const processedStateRepository = (): InboundProcessedStateRepository => ({
  isProcessed: async () => false,
  markProcessed: async () => undefined,
});

const executeWith = async (input: {
  messages: InboundMessage[];
  runTriage: jest.Mock;
  taskRepository: InboundTaskRepository;
}) =>
  new ProcessInboundMessagesUseCase({
    triageRepository: { runTriage: input.runTriage },
    taskRepository: input.taskRepository,
    processedStateRepository: processedStateRepository(),
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  }).execute({
    project,
    triageModel: 'model',
    criteriaText: 'criteria',
    messages: input.messages,
    reserveNewTask: () => true,
  });

const triageReturning = (judgements: unknown[]) =>
  jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => ({
    rawText: JSON.stringify({ judgements }),
    inputTokens: 1,
    outputTokens: 1,
  }));

const runWithOpenTask = async (input: {
  message: InboundMessage;
  judgement: Record<string, unknown>;
  task?: CandidateTask;
}) => {
  const createTask = jest.fn(async () => ({
    issueUrl: 'https://github.com/example-org/example-tasks/issues/99',
    title: 'Created task',
  }));
  const commentOnTask = jest.fn(async () => undefined);
  const runTriage = triageReturning([
    { messageId: input.message.messageId, ...input.judgement },
  ]);
  const execution = await executeWith({
    messages: [input.message],
    runTriage,
    taskRepository: repositoryOf({
      createTask,
      commentOnTask,
      searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
        tasks: input.task ? [input.task] : [],
        commentLookupFailures: [],
      })),
    }),
  });
  return { createTask, commentOnTask, runTriage, execution };
};

describe('ProcessInboundMessagesUseCase same-conversation decision', () => {
  const linkedTask = openTask(
    inboundTaskBody({ senderAddress: 'sender@example.com' }),
  );

  it('creates a new task for an action judgement even when the conversation is linked', async () => {
    const result = await runWithOpenTask({
      message: message({ messageId: 'action' }),
      judgement: { category: 'action', candidateIssueUrl: 'new' },
      task: linkedTask,
    });

    expect(result.createTask).toHaveBeenCalledTimes(1);
    expect(result.commentOnTask).not.toHaveBeenCalledWith(
      issueUrl,
      expect.anything(),
    );
  });

  it.each([
    [
      'record naming the linked task',
      { category: 'record', candidateIssueUrl: issueUrl },
    ],
    [
      'record without a candidate',
      { category: 'record', candidateIssueUrl: null },
    ],
  ])('records a %s judgement on the linked task', async (_name, judgement) => {
    const result = await runWithOpenTask({
      message: message({ messageId: 'follow-up' }),
      judgement,
      task: linkedTask,
    });

    expect(result.createTask).not.toHaveBeenCalled();
    expect(result.commentOnTask).toHaveBeenCalledWith(
      issueUrl,
      expect.stringContaining('Notice body of follow-up.'),
    );
  });

  it('ignores an ignore judgement on a linked conversation task', async () => {
    const result = await runWithOpenTask({
      message: message({ messageId: 'ignored' }),
      judgement: { category: 'ignore' },
      task: linkedTask,
    });

    expect(result.createTask).not.toHaveBeenCalled();
    expect(result.commentOnTask).not.toHaveBeenCalled();
    expect(result.execution.outcomes).toEqual([
      { messageKey: 'gmail:ignored', outcome: 'ignored' },
    ]);
  });

  it('lists the linked open task first in the candidate tasks prompt', async () => {
    const otherTask = {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/52',
      title: 'Other task',
      body: 'sender@example.com',
    };
    const createTask = jest.fn(async () => ({ issueUrl: 'new', title: 'new' }));
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = triageReturning([
      { messageId: 'prompt', category: 'record', candidateIssueUrl: issueUrl },
    ]);

    await executeWith({
      messages: [message({ messageId: 'prompt' })],
      runTriage,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
          tasks: [linkedTask, otherTask],
          commentLookupFailures: [],
        })),
      }),
    });

    const prompt = runTriage.mock.calls[0]?.[0].prompt ?? '';
    const candidateSection = prompt.slice(prompt.indexOf('candidate tasks:'));
    expect(candidateSection.indexOf(issueUrl)).toBeLessThan(
      candidateSection.indexOf(otherTask.issueUrl),
    );
  });

  it('uses normal routing when the linked task is closed', async () => {
    const result = await runWithOpenTask({
      message: message({ messageId: 'closed' }),
      judgement: { category: 'action', candidateIssueUrl: 'new' },
    });

    expect(result.createTask).toHaveBeenCalledTimes(1);
    expect(result.commentOnTask).not.toHaveBeenCalledWith(
      issueUrl,
      expect.anything(),
    );
  });

  it('creates a separate task for the second action in one same-conversation batch', async () => {
    const createTask = jest.fn(async () => ({ issueUrl, title: 'created' }));
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = triageReturning([
      { messageId: 'first', category: 'record', candidateIssueUrl: issueUrl },
      { messageId: 'second', category: 'action', candidateIssueUrl: 'new' },
    ]);

    await executeWith({
      messages: [
        message({ messageId: 'first' }),
        message({ messageId: 'second' }),
      ],
      runTriage,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
          tasks: [linkedTask],
          commentLookupFailures: [],
        })),
      }),
    });

    expect(commentOnTask).toHaveBeenCalledWith(
      issueUrl,
      expect.stringContaining('Notice body of first.'),
    );
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).not.toHaveBeenCalledWith(
      issueUrl,
      expect.stringContaining('Notice body of second.'),
    );
  });

  it.each([
    [
      'no sender key',
      message({ messageId: 'no-key' }),
      openTask(
        inboundTaskBody({ conversationId: 'thread-a', extra: 'unrelated' }),
      ),
      false,
    ],
    [
      'sender address key',
      message({ messageId: 'address-key' }),
      openTask('sender@example.com'),
      true,
    ],
    [
      'bulk sender address alone',
      message({ messageId: 'bulk', senderAddress: 'noreply@example.com' }),
      openTask('noreply@example.com'),
      false,
    ],
  ] as const)(
    'lists a same-conversation task only when it has an eligible sender key: %s',
    async (_name, inboundMessage, task, expectedListed) => {
      const result = await runWithOpenTask({
        message: inboundMessage,
        judgement: { category: 'action', candidateIssueUrl: 'new' },
        task,
      });

      const prompt = result.runTriage.mock.calls[0]?.[0].prompt ?? '';
      expect(prompt.split(/\s+/).some((token) => token === issueUrl)).toBe(
        expectedListed,
      );
    },
  );

  it('lists a task whose body contains a transaction number with a space before the number', async () => {
    const result = await runWithOpenTask({
      message: message({
        messageId: 'transaction',
        conversationId: 'different-thread',
        body: '案件番号は80012です。',
      }),
      judgement: { category: 'record', candidateIssueUrl: issueUrl },
      task: openTask('案件No 80012'),
    });

    const prompt = result.runTriage.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).toContain(issueUrl);
  });
});

describe('ProcessInboundMessagesUseCase same item decision', () => {
  it.each([
    ['record', 'record' as const, false],
    ['action', 'action' as const, true],
  ])(
    'routes a same-item %s judgement according to its category',
    async (_name, category, createsTask) => {
      const createTask = jest.fn(async () => ({
        issueUrl: 'new',
        title: 'new',
      }));
      const commentOnTask = jest.fn(async () => undefined);
      const task = {
        issueUrl,
        title: 'Listing task',
        body: 'Earlier listing',
      };
      const inboundMessage = message({
        messageId: category,
        conversationId: 'different-thread',
        body: 'Listing: https://shop.example.com/items/104517',
      });
      const runTriage = triageReturning([
        {
          messageId: category,
          category,
          candidateIssueUrl: createsTask ? 'new' : issueUrl,
        },
      ]);

      await executeWith({
        messages: [inboundMessage],
        runTriage,
        taskRepository: repositoryOf({
          createTask,
          commentOnTask,
          searchOpenTasksMentioning: jest.fn(async () => [task]),
        }),
      });

      expect(createTask).toHaveBeenCalledTimes(createsTask ? 1 : 0);
      if (createsTask)
        expect(commentOnTask).not.toHaveBeenCalledWith(
          issueUrl,
          expect.anything(),
        );
      else
        expect(commentOnTask).toHaveBeenCalledWith(
          issueUrl,
          expect.stringContaining('Listing:'),
        );
    },
  );

  it('ignores an ignore judgement on a linked item task', async () => {
    const createTask = jest.fn(async () => ({ issueUrl: 'new', title: 'new' }));
    const commentOnTask = jest.fn(async () => undefined);
    const inboundMessage = message({
      messageId: 'ignored-item',
      conversationId: 'different-thread',
      body: 'Listing: https://shop.example.com/items/104517',
    });
    const result = await executeWith({
      messages: [inboundMessage],
      runTriage: triageReturning([
        { messageId: 'ignored-item', category: 'ignore' },
      ]),
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksMentioning: jest.fn(async () => [
          { issueUrl, title: 'Listing task', body: 'Earlier listing' },
        ]),
      }),
    });

    expect(createTask).not.toHaveBeenCalled();
    expect(commentOnTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      { messageKey: 'gmail:ignored-item', outcome: 'ignored' },
    ]);
  });
});
