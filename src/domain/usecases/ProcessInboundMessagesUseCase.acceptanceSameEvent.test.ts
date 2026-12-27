import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-org/example-tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 10,
};

const taskUrl = 'https://github.com/example-org/example-tasks/issues/51';
const otherTaskUrl = 'https://github.com/example-org/example-tasks/issues/52';
const createdTaskUrl = 'https://github.com/example-org/example-tasks/issues/99';

const message = (input: {
  messageId: string;
  senderAddress?: string;
  conversationId?: string;
  sentAtIso?: string;
  subject?: string;
  body?: string;
}): InboundMessage => ({
  messageId: input.messageId,
  channel: 'gmail',
  conversationId: input.conversationId ?? 'conv-1',
  senderAddress: input.senderAddress ?? 'bank-sender@example.test',
  senderDisplayName: null,
  sentAtIso: input.sentAtIso ?? '2026-12-25T00:00:00Z',
  subject: input.subject ?? 'Notice',
  body: input.body ?? `Notice body ${input.messageId}`,
  labelIds: [],
  isSentByMailbox: false,
});

const task = (body: string, issueUrl = taskUrl): CandidateTask => ({
  issueUrl,
  title: 'Inbound notice task',
  body,
});

const repositoryOf = (input: {
  createTask: jest.Mock;
  commentOnTask: jest.Mock;
  searchOpenTasksRecordingConversation?: jest.Mock;
  searchOpenTasksCreatedFromInboundSince?: jest.Mock;
  searchOpenTasksMentioning?: jest.Mock;
}): InboundTaskRepository => ({
  searchOpenTasksMentioning:
    input.searchOpenTasksMentioning ?? jest.fn(async () => []),
  searchOpenTasksRecordingConversation:
    input.searchOpenTasksRecordingConversation ?? jest.fn(async () => []),
  findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
  commentOnTask: input.commentOnTask,
  createTask: input.createTask,
  searchOpenTasksCreatedFromInboundSince:
    input.searchOpenTasksCreatedFromInboundSince ?? jest.fn(async () => []),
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
  }).execute({
    project,
    triageModel: 'model',
    criteriaText: 'criteria',
    messages: input.messages,
    reserveNewTask: () => true,
  });

const triageReturning = (judgements: unknown[]) =>
  jest.fn(async () => ({
    rawText: JSON.stringify({ judgements }),
    inputTokens: 1,
    outputTokens: 1,
  }));

const runWith = async (input: {
  messages: InboundMessage[];
  judgements: unknown[];
  linkedTasks?: CandidateTask[];
  mentionedTasks?: CandidateTask[];
  createTaskResult?: CandidateTask;
}) => {
  const createTask = jest.fn(
    async () =>
      input.createTaskResult ??
      task('Created by inbound notice', createdTaskUrl),
  );
  const commentOnTask = jest.fn(async () => undefined);
  const runTriage = triageReturning(input.judgements);
  await executeWith({
    messages: input.messages,
    runTriage,
    taskRepository: repositoryOf({
      createTask,
      commentOnTask,
      searchOpenTasksCreatedFromInboundSince: jest.fn(
        async () => input.linkedTasks ?? [],
      ),
      searchOpenTasksMentioning: jest.fn(
        async () => input.mentionedTasks ?? [],
      ),
    }),
  });
  return { createTask, commentOnTask, runTriage };
};

describe('ProcessInboundMessagesUseCase same-event acceptance', () => {
  it('records a sign-in notice and two token notices from one conversation on one task', async () => {
    const messages = [
      message({ messageId: 'sign-in', body: 'Please sign in.' }),
      message({ messageId: 'token-1', body: 'One-time token TX-1001.' }),
      message({ messageId: 'token-2', body: 'One-time token TX-1001.' }),
    ];
    const result = await runWith({
      messages,
      judgements: [
        { messageId: 'sign-in', category: 'action', candidateIssueUrl: 'new' },
        {
          messageId: 'token-1',
          category: 'record',
          sameEventMessageId: 'sign-in',
        },
        {
          messageId: 'token-2',
          category: 'record',
          sameEventMessageId: 'sign-in',
        },
      ],
    });

    expect(result.createTask).toHaveBeenCalledTimes(1);
    expect(result.commentOnTask).toHaveBeenCalledWith(
      createdTaskUrl,
      expect.stringContaining('One-time token TX-1001.'),
    );
    expect(result.commentOnTask).toHaveBeenCalledTimes(2);
  });

  it('records same-transaction notices from one sender and two counterparties on one task per group', async () => {
    const messages = [
      ...['bank-1', 'bank-2', 'bank-3', 'bank-4'].map((messageId) =>
        message({ messageId, body: 'Payment TX-1001.' }),
      ),
      message({
        messageId: 'app-1',
        senderAddress: 'payment-app@example.test',
        body: 'Payment TX-1001.',
      }),
      message({
        messageId: 'remittance-1',
        senderAddress: 'remittance-service@example.test',
        body: 'Payment TX-1001.',
      }),
    ];
    const result = await runWith({
      messages,
      judgements: [
        { messageId: 'bank-1', category: 'action', candidateIssueUrl: 'new' },
        ...messages.slice(1, 3).map(({ messageId }) => ({
          messageId,
          category: 'record',
          sameEventMessageId: 'bank-1',
        })),
        {
          messageId: 'bank-4',
          category: 'action',
          candidateIssueUrl: 'new',
        },
        ...messages.slice(4).map(({ messageId }) => ({
          messageId,
          category: 'record',
          sameEventMessageId: 'bank-4',
        })),
      ],
    });

    expect(result.createTask).toHaveBeenCalledTimes(1);
    expect(result.commentOnTask).toHaveBeenCalledTimes(5);
    for (const { body } of messages.slice(1)) {
      expect(result.commentOnTask).toHaveBeenCalledWith(
        createdTaskUrl,
        expect.stringContaining(body),
      );
    }
  });

  it('records a marketplace notice on the open task containing the same item URL', async () => {
    const itemUrl = 'https://example.test/items/2001';
    const openTask = task(`Existing deal for ${itemUrl} and TX-1001.`);
    const result = await runWith({
      messages: [
        message({
          messageId: 'marketplace',
          senderAddress: 'marketplace@example.test',
          conversationId: 'conv-marketplace',
          body: `Item ${itemUrl}; transaction TX-1001.`,
        }),
      ],
      mentionedTasks: [openTask],
      judgements: [
        {
          messageId: 'marketplace',
          category: 'record',
          candidateIssueUrl: taskUrl,
        },
      ],
    });

    expect(result.createTask).not.toHaveBeenCalled();
    expect(result.commentOnTask).toHaveBeenCalledWith(
      taskUrl,
      expect.stringContaining(itemUrl),
    );
  });

  it('records later token notices on the task created by an earlier run', async () => {
    const conversationId = 'bank-conversation';
    let taskA: CandidateTask | undefined;
    const createTask = jest.fn(async (input: { body: string }) => {
      const issueUrl =
        createTask.mock.calls.length === 1 ? createdTaskUrl : otherTaskUrl;
      taskA = task(input.body, issueUrl);
      return taskA;
    });
    const commentOnTask = jest.fn(async (issueUrl: string, body: string) => {
      if (taskA?.issueUrl === issueUrl)
        taskA = { ...taskA, body: `${taskA.body}\n\n${body}` };
    });
    const repository = repositoryOf({
      createTask,
      commentOnTask,
      searchOpenTasksCreatedFromInboundSince: jest.fn(async () =>
        taskA === undefined ? [] : [taskA],
      ),
    });
    const firstRun = await executeWith({
      messages: [
        message({
          messageId: 'login-notice',
          conversationId,
          sentAtIso: '2026-12-25T01:00:00Z',
          body: 'Sign-in notice.',
        }),
      ],
      runTriage: triageReturning([
        {
          messageId: 'login-notice',
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ]),
      taskRepository: repository,
    });
    const secondRun = await executeWith({
      messages: [
        message({
          messageId: 'token-notice-1',
          conversationId,
          sentAtIso: '2026-12-25T02:00:00Z',
          body: 'One-time token notice.',
        }),
        message({
          messageId: 'token-notice-2',
          conversationId,
          sentAtIso: '2026-12-25T02:01:00Z',
          body: 'One-time token notice.',
        }),
      ],
      runTriage: triageReturning([
        {
          messageId: 'token-notice-1',
          category: 'record',
          candidateIssueUrl: createdTaskUrl,
        },
        {
          messageId: 'token-notice-2',
          category: 'record',
          candidateIssueUrl: createdTaskUrl,
        },
      ]),
      taskRepository: repository,
    });

    expect(firstRun.outcomes[0]?.outcome).toBe('taskCreated');
    expect(taskA?.body).toContain(`Conversation id: ${conversationId}`);
    expect(secondRun.outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          messageKey: 'gmail:token-notice-1',
          outcome: 'threadMatchedWoken',
          issueUrl: createdTaskUrl,
        }),
        expect.objectContaining({
          messageKey: 'gmail:token-notice-2',
          outcome: 'threadMatchedWoken',
          issueUrl: createdTaskUrl,
        }),
      ]),
    );
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledTimes(2);
    expect(commentOnTask).toHaveBeenCalledWith(
      createdTaskUrl,
      expect.stringContaining(`Conversation id: ${conversationId}`),
    );
  });

  it('applies the judgement destination and closed-task routing rules for a linked message', async () => {
    const cases: Array<{
      name: string;
      judgement: Record<string, unknown>;
      linkedTasks: CandidateTask[];
      mentionedTasks: CandidateTask[];
      expectedCreateCount: number;
      expectedCommentUrl: string | null;
    }> = [
      {
        name: 'action creates a new task',
        judgement: { category: 'action', candidateIssueUrl: 'new' },
        linkedTasks: [task('Open linked task.')],
        mentionedTasks: [],
        expectedCreateCount: 1,
        expectedCommentUrl: null,
      },
      {
        name: 'record uses a different open task',
        judgement: { category: 'record', candidateIssueUrl: otherTaskUrl },
        linkedTasks: [task('Open linked task.')],
        mentionedTasks: [task('Different open task.', otherTaskUrl)],
        expectedCreateCount: 0,
        expectedCommentUrl: otherTaskUrl,
      },
      {
        name: 'ignore records on the linked task',
        judgement: { category: 'ignore' },
        linkedTasks: [task('Open linked task.')],
        mentionedTasks: [],
        expectedCreateCount: 0,
        expectedCommentUrl: taskUrl,
      },
      {
        name: 'closed linked task follows normal action routing',
        judgement: { category: 'action', candidateIssueUrl: 'new' },
        linkedTasks: [],
        mentionedTasks: [],
        expectedCreateCount: 1,
        expectedCommentUrl: null,
      },
    ];

    for (const testCase of cases) {
      const result = await runWith({
        messages: [message({ messageId: testCase.name })],
        judgements: [{ messageId: testCase.name, ...testCase.judgement }],
        linkedTasks: testCase.linkedTasks,
        mentionedTasks: testCase.mentionedTasks,
      });

      expect(result.createTask).toHaveBeenCalledTimes(
        testCase.expectedCreateCount,
      );
      if (testCase.expectedCommentUrl === null) {
        expect(result.commentOnTask).not.toHaveBeenCalledWith(
          taskUrl,
          expect.anything(),
        );
      } else {
        expect(result.commentOnTask).toHaveBeenCalledWith(
          testCase.expectedCommentUrl,
          expect.any(String),
        );
      }
    }
  });

  it('uses normal routing when no linked task is open', async () => {
    const result = await runWith({
      messages: [message({ messageId: 'closed-linked-action' })],
      judgements: [
        {
          messageId: 'closed-linked-action',
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ],
    });

    expect(result.createTask).toHaveBeenCalledTimes(1);
    expect(result.commentOnTask).not.toHaveBeenCalledWith(
      taskUrl,
      expect.anything(),
    );
  });
});
