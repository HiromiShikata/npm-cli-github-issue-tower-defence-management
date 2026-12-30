import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import {
  inboundNewTaskBodyOf,
  inboundTaskCommentBodyOf,
} from '../services/inboundMessage/inboundTaskComment';
import { InboundSearchRateLimitError } from '../services/inboundMessage/inboundSearchRateLimit';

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
    input.searchOpenTasksCreatedFromInboundSince ??
    jest.fn(async () => ({ tasks: [], commentLookupFailures: [] })),
});

const processedStateRepository = (
  markProcessed = jest.fn(async () => undefined),
): InboundProcessedStateRepository => ({
  isProcessed: async () => false,
  markProcessed,
});

const executeWith = async (input: {
  messages: InboundMessage[];
  runTriage: jest.Mock;
  taskRepository: InboundTaskRepository;
  markProcessed?: jest.Mock;
}) =>
  new ProcessInboundMessagesUseCase({
    triageRepository: { runTriage: input.runTriage },
    taskRepository: input.taskRepository,
    processedStateRepository: processedStateRepository(input.markProcessed),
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
  jest.fn(async (_input: { prompt: string }) => ({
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
  const execution = await executeWith({
    messages: input.messages,
    runTriage,
    taskRepository: repositoryOf({
      createTask,
      commentOnTask,
      searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
        tasks: input.linkedTasks ?? [],
        commentLookupFailures: [],
      })),
      searchOpenTasksMentioning: jest.fn(
        async () => input.mentionedTasks ?? [],
      ),
    }),
  });
  return { createTask, commentOnTask, runTriage, execution };
};

describe('ProcessInboundMessagesUseCase same-event acceptance', () => {
  it('returns searchRateLimited outcomes without triage or processing when recent-task search is rate limited', async () => {
    const messages = [
      message({ messageId: 'limited-1' }),
      message({ messageId: 'limited-2' }),
    ];
    const error = new InboundSearchRateLimitError(
      'recent task search limited',
      1790000000,
    );
    const runTriage = jest.fn();
    const markProcessed = jest.fn(async () => undefined);
    const result = await executeWith({
      messages,
      runTriage,
      markProcessed,
      taskRepository: repositoryOf({
        createTask: jest.fn(),
        commentOnTask: jest.fn(),
        searchOpenTasksCreatedFromInboundSince: jest.fn(async () => {
          throw error;
        }),
      }),
    });

    expect(result.outcomes).toEqual(
      messages.map((input) => ({
        messageKey: `gmail:${input.messageId}`,
        outcome: 'searchRateLimited',
        reason: error.message,
        resetAtEpochSeconds: error.resetAtEpochSeconds,
      })),
    );
    expect(runTriage).not.toHaveBeenCalled();
    expect(markProcessed).not.toHaveBeenCalled();
  });

  it('returns failed outcomes without triage or processing when recent-task search fails', async () => {
    const messages = [
      message({ messageId: 'failed-1' }),
      message({ messageId: 'failed-2' }),
    ];
    const runTriage = jest.fn();
    const markProcessed = jest.fn(async () => undefined);
    const result = await executeWith({
      messages,
      runTriage,
      markProcessed,
      taskRepository: repositoryOf({
        createTask: jest.fn(),
        commentOnTask: jest.fn(),
        searchOpenTasksCreatedFromInboundSince: jest.fn(async () => {
          throw new Error('recent task search failed');
        }),
      }),
    });

    expect(result.outcomes).toHaveLength(messages.length);
    for (const outcome of result.outcomes) {
      expect(outcome.outcome).toBe('failed');
      if (outcome.outcome === 'failed')
        expect(outcome.reason).toContain('recent task search failed');
    }
    expect(runTriage).not.toHaveBeenCalled();
    expect(markProcessed).not.toHaveBeenCalled();
  });

  it('links an older inbound task returned by the conversation candidate search', async () => {
    const incoming = message({
      messageId: 'older-conversation-follow-up',
      conversationId: 'old-conversation',
      body: 'A same-matter follow-up.',
    });
    const olderTask = task(
      inboundNewTaskBodyOf({
        ...incoming,
        sentAtIso: '2026-12-20T00:00:00Z',
        body: 'Original same-matter notice.',
      }),
      taskUrl,
    );
    const createTask = jest.fn();
    const commentOnTask = jest.fn(async () => undefined);
    const triagePrompts: string[] = [];
    const runTriage = jest.fn(async (input: { prompt: string }) => {
      triagePrompts.push(input.prompt);
      return {
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: incoming.messageId,
              category: 'record',
              candidateIssueUrl: taskUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      };
    });
    const result = await executeWith({
      messages: [incoming],
      runTriage,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
          tasks: [],
          commentLookupFailures: [],
        })),
        searchOpenTasksRecordingConversation: jest.fn(async () => [olderTask]),
      }),
    });

    expect(triagePrompts[0]).toContain(taskUrl);
    expect(commentOnTask).toHaveBeenCalledWith(
      taskUrl,
      expect.stringContaining(incoming.body),
    );
    expect(createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      expect.objectContaining({ outcome: 'recorded', issueUrl: taskUrl }),
    ]);
  });

  it('lists a conversation-linked open task older than the recent-task window first and records the follow-up on it', async () => {
    const incoming = message({
      messageId: 'week-old-conversation-follow-up',
      conversationId: 'week-old-conversation',
      sentAtIso: '2026-12-25T00:00:00Z',
      body: 'A same-matter follow-up a week later.',
    });
    const weekOldTask = task(
      inboundNewTaskBodyOf({
        ...incoming,
        sentAtIso: '2026-12-18T00:00:00Z',
        body: 'Original notice a week earlier.',
      }),
      taskUrl,
    );
    const createdSinceValues: string[] = [];
    const createTask = jest.fn();
    const commentOnTask = jest.fn(async () => undefined);
    const triagePrompts: string[] = [];
    const runTriage = jest.fn(async (input: { prompt: string }) => {
      triagePrompts.push(input.prompt);
      return {
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: incoming.messageId,
              category: 'record',
              candidateIssueUrl: taskUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      };
    });
    const result = await executeWith({
      messages: [incoming],
      runTriage,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince: jest.fn(
          async (_taskRepository: string, createdSinceIso: string) => {
            createdSinceValues.push(createdSinceIso);
            return { tasks: [], commentLookupFailures: [] };
          },
        ),
        searchOpenTasksRecordingConversation: jest.fn(async () => [
          weekOldTask,
        ]),
      }),
    });

    expect(createdSinceValues).toEqual(['2026-12-24T00:00:00.000Z']);
    const prompt = triagePrompts[0] ?? '';
    const candidateSection = prompt.slice(prompt.indexOf('candidate tasks:'));
    expect(candidateSection.indexOf(taskUrl)).toBeGreaterThanOrEqual(0);
    expect(candidateSection.indexOf(taskUrl)).toBe(
      candidateSection.indexOf('https://github.com/'),
    );
    expect(commentOnTask).toHaveBeenCalledWith(
      taskUrl,
      expect.stringContaining(incoming.body),
    );
    expect(createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      expect.objectContaining({ outcome: 'recorded', issueUrl: taskUrl }),
    ]);
  });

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
          candidateIssueUrl: null,
        },
        {
          messageId: 'token-2',
          category: 'record',
          candidateIssueUrl: null,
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

  it('records the same payment reported by two companies on one task when the model links them', async () => {
    const messages = [
      message({
        messageId: 'bank-1',
        conversationId: 'bank-conversation',
        body: 'Payment of 25.00 received.',
      }),
      message({
        messageId: 'app-1',
        senderAddress: 'payment-app@example.test',
        conversationId: 'payment-app-conversation',
        body: 'Payment of 25.00 sent.',
      }),
    ];
    const result = await runWith({
      messages,
      judgements: [
        { messageId: 'bank-1', category: 'action', candidateIssueUrl: 'new' },
        {
          messageId: 'app-1',
          category: 'record',
          sameEventMessageId: 'bank-1',
        },
      ],
    });

    expect(result.createTask).toHaveBeenCalledTimes(1);
    expect(result.commentOnTask).toHaveBeenCalledTimes(1);
    for (const { body } of messages.slice(1)) {
      expect(result.commentOnTask).toHaveBeenCalledWith(
        createdTaskUrl,
        expect.stringContaining(body),
      );
    }
  });

  it('records a marketplace notice on the open task containing the same item URL', async () => {
    const itemUrl = 'https://example.test/items/2001';
    const notice = message({
      messageId: 'marketplace',
      senderAddress: 'marketplace@example.test',
      conversationId: 'conv-marketplace',
      body: `Item ${itemUrl}; transaction TX-1001.`,
    });
    const openTask = task(
      inboundNewTaskBodyOf({
        ...notice,
        body: `Item ${itemUrl} transaction TX-1001.`,
      }),
    );
    const result = await runWith({
      messages: [notice],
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
      searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
        tasks: taskA === undefined ? [] : [taskA],
        commentLookupFailures: [],
      })),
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
          outcome: 'recorded',
          issueUrl: createdTaskUrl,
        }),
        expect.objectContaining({
          messageKey: 'gmail:token-notice-2',
          outcome: 'recorded',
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

  it('records a later cross-run token notice on the sign-in task', async () => {
    const signIn = message({
      messageId: 'cross-run-sign-in',
      conversationId: 'sign-in-conversation',
      subject: 'Sign-in notice',
      body: 'Please sign in.',
    });
    const earlierToken = message({
      messageId: 'cross-run-token',
      conversationId: 'token-conversation',
      subject: 'Token notice',
      body: 'One-time token TX-1001.',
    });
    const laterToken = message({
      messageId: 'cross-run-later-token',
      conversationId: 'token-conversation',
      subject: 'Token notice',
      body: 'One-time token TX-1001.',
    });
    const searchOpenTasksCreatedFromInboundSince = jest
      .fn()
      .mockResolvedValueOnce({ tasks: [], commentLookupFailures: [] })
      .mockResolvedValueOnce({
        tasks: [
          task(
            `${inboundNewTaskBodyOf(signIn)}\n\n${inboundTaskCommentBodyOf(earlierToken)}`,
            taskUrl,
          ),
        ],
        commentLookupFailures: [],
      });
    const createTask = jest.fn(async () =>
      task(inboundNewTaskBodyOf(signIn), taskUrl),
    );
    const commentOnTask = jest.fn(async () => undefined);
    const repository = repositoryOf({
      createTask,
      commentOnTask,
      searchOpenTasksCreatedFromInboundSince,
    });

    await executeWith({
      messages: [signIn],
      runTriage: triageReturning([
        {
          messageId: signIn.messageId,
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ]),
      taskRepository: repository,
    });
    const secondRun = await executeWith({
      messages: [laterToken],
      runTriage: triageReturning([
        {
          messageId: laterToken.messageId,
          category: 'record',
          candidateIssueUrl: null,
        },
      ]),
      taskRepository: repository,
    });

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      taskUrl,
      expect.stringContaining('One-time token TX-1001.'),
    );
    expect(secondRun.outcomes).toEqual([
      {
        messageKey: 'gmail:cross-run-later-token',
        outcome: 'recorded',
        issueUrl: taskUrl,
      },
    ]);
  });

  it('applies the judgement destination and closed-task routing rules for a linked message', async () => {
    const cases: Array<{
      name: string;
      judgement: Record<string, unknown>;
      linkedTasks: CandidateTask[];
      mentionedTasks: CandidateTask[];
      expectedCreateCount: number;
      expectedCommentUrl: string | null;
      subject?: string;
    }> = [
      {
        name: 'action creates a new task',
        judgement: { category: 'action', candidateIssueUrl: 'new' },
        linkedTasks: [
          task(
            inboundNewTaskBodyOf(
              message({ messageId: 'action creates a new task' }),
            ),
          ),
        ],
        mentionedTasks: [],
        expectedCreateCount: 1,
        expectedCommentUrl: null,
      },
      {
        name: 'record uses a different open task',
        judgement: { category: 'record', candidateIssueUrl: otherTaskUrl },
        linkedTasks: [
          task(
            inboundNewTaskBodyOf(
              message({ messageId: 'record uses a different open task' }),
            ),
          ),
        ],
        mentionedTasks: [
          task(
            'Different open task for bank-sender@example.test and Example Company.',
            otherTaskUrl,
          ),
        ],
        expectedCreateCount: 0,
        expectedCommentUrl: otherTaskUrl,
        subject: '[Example Company] Notice',
      },
      {
        name: 'ignore leaves the linked task untouched',
        judgement: { category: 'ignore' },
        linkedTasks: [
          task(
            inboundNewTaskBodyOf(
              message({ messageId: 'ignore leaves the linked task untouched' }),
            ),
          ),
        ],
        mentionedTasks: [],
        expectedCreateCount: 0,
        expectedCommentUrl: null,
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
        messages: [
          message({
            messageId: testCase.name,
            subject: testCase.subject,
          }),
        ],
        judgements: [{ messageId: testCase.name, ...testCase.judgement }],
        linkedTasks: testCase.linkedTasks,
        mentionedTasks: testCase.mentionedTasks,
      });

      if (testCase.name === 'record uses a different open task') {
        const prompt = result.runTriage.mock.calls[0]?.[0]?.prompt ?? '';
        expect(prompt.split(/\s+/)).toContain(otherTaskUrl);
      }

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

  it('does not record an offered task URL that was not offered', async () => {
    const unofferedTaskUrl =
      'https://github.com/example-org/example-tasks/issues/77';
    const result = await runWith({
      messages: [message({ messageId: 'record-unoffered-task' })],
      judgements: [
        {
          messageId: 'record-unoffered-task',
          category: 'record',
          candidateIssueUrl: unofferedTaskUrl,
        },
      ],
    });

    expect(result.commentOnTask).not.toHaveBeenCalledWith(
      unofferedTaskUrl,
      expect.anything(),
    );
    expect(result.createTask).not.toHaveBeenCalled();
    const outcome = result.execution.outcomes[0];
    expect(outcome).toBeDefined();
    expect(['unjudged', 'failed']).toContain(outcome?.outcome);
    expect(outcome?.outcome).not.toBe('recorded');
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

  it('records a token notice from a different conversation on the task from the earlier run', async () => {
    let createdTask: CandidateTask | undefined;
    const createTask = jest.fn(async (input: { body: string }) => {
      createdTask = task(input.body, createdTaskUrl);
      return createdTask;
    });
    const commentOnTask = jest.fn(async () => undefined);
    const repository = repositoryOf({
      createTask,
      commentOnTask,
      searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
        tasks: createdTask === undefined ? [] : [createdTask],
        commentLookupFailures: [],
      })),
    });
    const firstMessage = message({
      messageId: 'cross-conversation-login',
      conversationId: 'login-conversation',
      sentAtIso: '2026-12-25T03:00:00Z',
      body: 'Sign-in notice.',
    });
    const secondMessage = message({
      messageId: 'cross-conversation-token',
      conversationId: 'token-conversation',
      sentAtIso: '2026-12-25T03:01:00Z',
      body: 'One-time token notice issued for the sign-in.',
    });

    const firstRun = await executeWith({
      messages: [firstMessage],
      runTriage: triageReturning([
        {
          messageId: firstMessage.messageId,
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ]),
      taskRepository: repository,
    });
    const secondRun = await executeWith({
      messages: [secondMessage],
      runTriage: triageReturning([
        {
          messageId: secondMessage.messageId,
          category: 'record',
          candidateIssueUrl: createdTaskUrl,
        },
      ]),
      taskRepository: repository,
    });

    expect(firstRun.outcomes[0]?.outcome).toBe('taskCreated');
    expect(secondRun.outcomes).toEqual([
      expect.objectContaining({
        messageKey: `gmail:${secondMessage.messageId}`,
        outcome: 'recorded',
        issueUrl: createdTaskUrl,
      }),
    ]);
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      createdTaskUrl,
      expect.stringContaining(secondMessage.body),
    );
  });

  it('records a later action token notice on the task created by an earlier run', async () => {
    let createdTask: CandidateTask | undefined;
    const createTask = jest.fn(async (input: { body: string }) => {
      createdTask = task(input.body, createdTaskUrl);
      return createdTask;
    });
    const commentOnTask = jest.fn(async () => undefined);
    const repository = repositoryOf({
      createTask,
      commentOnTask,
      searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
        tasks: createdTask === undefined ? [] : [createdTask],
        commentLookupFailures: [],
      })),
    });
    const signInMessage = message({
      messageId: 'cross-run-login',
      senderAddress: 'sign-in@example.test',
      conversationId: 'sign-in-conversation',
      sentAtIso: '2026-12-25T05:00:00Z',
      body: 'Sign-in notice.',
    });
    const tokenMessage = message({
      messageId: 'cross-run-token',
      senderAddress: 'token@example.test',
      conversationId: 'token-conversation',
      sentAtIso: '2026-12-25T05:01:00Z',
      body: 'One-time token notice.',
    });

    const firstRun = await executeWith({
      messages: [signInMessage],
      runTriage: triageReturning([
        {
          messageId: signInMessage.messageId,
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ]),
      taskRepository: repository,
    });
    const secondRun = await executeWith({
      messages: [tokenMessage],
      runTriage: triageReturning([
        {
          messageId: tokenMessage.messageId,
          category: 'action',
          candidateIssueUrl: createdTaskUrl,
        },
      ]),
      taskRepository: repository,
    });

    expect(firstRun.outcomes[0]?.outcome).toBe('taskCreated');
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      createdTaskUrl,
      expect.stringContaining(tokenMessage.body),
    );
    expect(secondRun.outcomes).toEqual([
      expect.objectContaining({
        issueUrl: createdTaskUrl,
      }),
    ]);
  });

  it('records a no-action follow-up with a different subject on the task created in the same run', async () => {
    const signIn = message({
      messageId: 'same-conversation-sign-in',
      conversationId: 'same-conversation',
      sentAtIso: '2026-12-25T04:00:00Z',
      subject: 'Sign-in required',
      body: 'Please sign in.',
    });
    const followUp = message({
      messageId: 'same-conversation-follow-up',
      conversationId: 'same-conversation',
      sentAtIso: '2026-12-25T04:01:00Z',
      subject: 'Additional security information',
      body: 'This is a follow-up and requires no action.',
    });
    const result = await runWith({
      messages: [signIn, followUp],
      judgements: [
        {
          messageId: signIn.messageId,
          category: 'action',
          candidateIssueUrl: 'new',
        },
        {
          messageId: followUp.messageId,
          category: 'record',
          candidateIssueUrl: null,
        },
      ],
    });

    expect(result.createTask).toHaveBeenCalledTimes(1);
    expect(result.commentOnTask).toHaveBeenCalledWith(
      createdTaskUrl,
      expect.stringContaining(followUp.body),
    );
  });

  const itemUrl = 'https://example.test/items/2002';
  const sameEventCases: Array<{
    name: string;
    referencedMessage: InboundMessage;
    referencingMessage: InboundMessage;
    judgements: unknown[];
    linkedTasks?: CandidateTask[];
    expectedCreateCount: number;
    expectedReferencingOutcome?: 'taskCreated';
  }> = [
    {
      name: 'same conversation with referenced judgement first',
      referencedMessage: message({
        messageId: 'same-conversation-referenced-first',
        conversationId: 'same-conversation',
        sentAtIso: '2026-12-25T06:00:00Z',
        body: 'Sign-in notice.',
      }),
      referencingMessage: message({
        messageId: 'same-conversation-referencing-first',
        conversationId: 'same-conversation',
        sentAtIso: '2026-12-25T06:01:00Z',
        body: 'One-time token notice.',
      }),
      judgements: [
        {
          messageId: 'same-conversation-referenced-first',
          category: 'action',
          candidateIssueUrl: 'new',
        },
        {
          messageId: 'same-conversation-referencing-first',
          category: 'action',
          candidateIssueUrl: 'new',
          sameEventMessageId: 'same-conversation-referenced-first',
        },
      ],
      expectedCreateCount: 1,
    },
    {
      name: 'same conversation with referencing judgement first',
      referencedMessage: message({
        messageId: 'same-conversation-referenced-second',
        conversationId: 'same-conversation-reversed',
        sentAtIso: '2026-12-25T06:00:00Z',
        body: 'Sign-in notice.',
      }),
      referencingMessage: message({
        messageId: 'same-conversation-referencing-second',
        conversationId: 'same-conversation-reversed',
        sentAtIso: '2026-12-25T06:01:00Z',
        body: 'One-time token notice.',
      }),
      judgements: [
        {
          messageId: 'same-conversation-referencing-second',
          category: 'action',
          candidateIssueUrl: 'new',
          sameEventMessageId: 'same-conversation-referenced-second',
        },
        {
          messageId: 'same-conversation-referenced-second',
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ],
      expectedCreateCount: 1,
    },
    {
      name: 'same item with transaction number',
      referencedMessage: message({
        messageId: 'same-item-referenced',
        conversationId: 'item-conversation-a',
        sentAtIso: '2026-12-25T06:00:00Z',
        body: `Payment received for ${itemUrl}; transaction TX-2002.`,
      }),
      referencingMessage: message({
        messageId: 'same-item-referencing',
        conversationId: 'item-conversation-b',
        sentAtIso: '2026-12-25T06:01:00Z',
        body: `Payment confirmed for ${itemUrl}; transaction TX-2002.`,
      }),
      judgements: [
        {
          messageId: 'same-item-referencing',
          category: 'action',
          candidateIssueUrl: 'new',
          sameEventMessageId: 'same-item-referenced',
        },
        {
          messageId: 'same-item-referenced',
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ],
      expectedCreateCount: 1,
    },
    {
      name: 'same item with transaction number and reversed judgements',
      referencedMessage: message({
        messageId: 'same-item-referenced-reversed',
        conversationId: 'item-conversation-c',
        sentAtIso: '2026-12-25T06:00:00Z',
        body: `Payment received for ${itemUrl}; transaction TX-2002.`,
      }),
      referencingMessage: message({
        messageId: 'same-item-referencing-reversed',
        conversationId: 'item-conversation-d',
        sentAtIso: '2026-12-25T06:01:00Z',
        body: `Payment confirmed for ${itemUrl}; transaction TX-2002.`,
      }),
      judgements: [
        {
          messageId: 'same-item-referencing-reversed',
          category: 'action',
          candidateIssueUrl: 'new',
          sameEventMessageId: 'same-item-referenced-reversed',
        },
        {
          messageId: 'same-item-referenced-reversed',
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ],
      expectedCreateCount: 1,
    },
    {
      name: 'no conversation or item link',
      referencedMessage: message({
        messageId: 'unlinked-referenced',
        conversationId: 'unlinked-conversation-a',
        sentAtIso: '2026-12-25T06:00:00Z',
        body: 'A notice without a conversation or item link.',
      }),
      referencingMessage: message({
        messageId: 'unlinked-referencing',
        conversationId: 'unlinked-conversation-b',
        sentAtIso: '2026-12-25T06:01:00Z',
        body: 'A separate notice naming the same event.',
      }),
      judgements: [
        {
          messageId: 'unlinked-referenced',
          category: 'action',
          candidateIssueUrl: 'new',
        },
        {
          messageId: 'unlinked-referencing',
          category: 'action',
          candidateIssueUrl: 'new',
          sameEventMessageId: 'unlinked-referenced',
        },
      ],
      expectedCreateCount: 1,
    },
    {
      name: 'no conversation or item link with reversed judgements',
      referencedMessage: message({
        messageId: 'unlinked-referenced-reversed',
        conversationId: 'unlinked-conversation-c',
        sentAtIso: '2026-12-25T06:00:00Z',
        body: 'A notice without a conversation or item link.',
      }),
      referencingMessage: message({
        messageId: 'unlinked-referencing-reversed',
        conversationId: 'unlinked-conversation-d',
        sentAtIso: '2026-12-25T06:01:00Z',
        body: 'A separate notice naming the same event.',
      }),
      judgements: [
        {
          messageId: 'unlinked-referencing-reversed',
          category: 'action',
          candidateIssueUrl: 'new',
          sameEventMessageId: 'unlinked-referenced-reversed',
        },
        {
          messageId: 'unlinked-referenced-reversed',
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ],
      expectedCreateCount: 1,
    },
    {
      name: 'action without same event keeps its linked conversation separate',
      referencedMessage: message({
        messageId: 'linked-conversation-existing',
        conversationId: 'linked-conversation',
        body: 'Earlier notice.',
      }),
      referencingMessage: message({
        messageId: 'linked-conversation-action',
        conversationId: 'linked-conversation',
        body: 'New action notice.',
      }),
      judgements: [
        {
          messageId: 'linked-conversation-action',
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ],
      linkedTasks: [
        task(
          inboundNewTaskBodyOf(
            message({
              messageId: 'linked-conversation-existing',
              conversationId: 'linked-conversation',
              body: 'Earlier notice.',
            }),
          ),
          taskUrl,
        ),
      ],
      expectedCreateCount: 1,
      expectedReferencingOutcome: 'taskCreated',
    },
  ];

  it.each(sameEventCases)(
    'routes action judgements naming a same-event message to the referenced task: $name',
    async (testCase) => {
      const result = await runWith({
        messages: [testCase.referencedMessage, testCase.referencingMessage],
        judgements: testCase.judgements,
        linkedTasks: testCase.linkedTasks,
      });

      expect(result.createTask).toHaveBeenCalledTimes(
        testCase.expectedCreateCount,
      );
      if (testCase.expectedReferencingOutcome === undefined)
        expect(result.commentOnTask).toHaveBeenCalledWith(
          createdTaskUrl,
          expect.stringContaining(testCase.referencingMessage.body),
        );
      expect(result.execution.outcomes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            messageKey: `gmail:${testCase.referencingMessage.messageId}`,
            issueUrl: createdTaskUrl,
            ...(testCase.expectedReferencingOutcome === undefined
              ? {}
              : { outcome: testCase.expectedReferencingOutcome }),
          }),
        ]),
      );
    },
  );

  const recordSameEventWithoutTaskCases: Array<{
    name: string;
    referencedMessage: InboundMessage;
    referencingMessage: InboundMessage;
    linkedTasks: CandidateTask[];
    mentionedTasks?: CandidateTask[];
    candidateIssueUrl: string | null;
    expectedCommentUrl: string | null;
    expectedIssueUrl: string | null;
    expectedCreateCount: number;
  }> = [
    {
      name: 'conversation-linked task receives a record without a candidate URL',
      referencedMessage: message({
        messageId: 'record-conversation-referenced',
        conversationId: 'record-conversation',
        body: 'Sign-in notice for the conversation-linked task.',
      }),
      referencingMessage: message({
        messageId: 'record-conversation-referencing',
        conversationId: 'record-conversation',
        body: 'Follow-up notice for the conversation-linked task.',
      }),
      linkedTasks: [
        task(
          inboundNewTaskBodyOf(
            message({
              messageId: 'record-conversation-referenced',
              conversationId: 'record-conversation',
              body: 'Sign-in notice for the conversation-linked task.',
            }),
          ),
        ),
      ],
      candidateIssueUrl: null,
      expectedCommentUrl: taskUrl,
      expectedIssueUrl: taskUrl,
      expectedCreateCount: 0,
    },
    {
      name: 'item-linked task receives a record without a candidate URL',
      referencedMessage: message({
        messageId: 'record-item-referenced',
        conversationId: 'record-item-conversation-a',
        body: `Payment received for ${itemUrl}; transaction TX-2002.`,
      }),
      referencingMessage: message({
        messageId: 'record-item-referencing',
        conversationId: 'record-item-conversation-b',
        body: `Payment confirmed for ${itemUrl}; transaction TX-2002.`,
      }),
      linkedTasks: [],
      mentionedTasks: [
        task(
          inboundNewTaskBodyOf(
            message({
              messageId: 'record-item-referenced',
              conversationId: 'record-item-conversation-a',
              body: `Payment received for ${itemUrl}; transaction TX-2002.`,
            }),
          ),
        ),
      ],
      candidateIssueUrl: null,
      expectedCommentUrl: taskUrl,
      expectedIssueUrl: taskUrl,
      expectedCreateCount: 0,
    },
    {
      name: 'candidate task receives a record instead of the linked task',
      referencedMessage: message({
        messageId: 'record-candidate-referenced',
        conversationId: 'record-candidate-conversation',
        body: 'Sign-in notice for the candidate routing case.',
      }),
      referencingMessage: message({
        messageId: 'record-candidate-referencing',
        conversationId: 'record-candidate-conversation',
        subject: '[Example Company] Notice',
        body: 'Follow-up notice for the candidate routing case.',
      }),
      linkedTasks: [
        task(
          inboundNewTaskBodyOf(
            message({
              messageId: 'record-candidate-referenced',
              conversationId: 'record-candidate-conversation',
              body: 'Sign-in notice for the candidate routing case.',
            }),
          ),
        ),
      ],
      mentionedTasks: [
        task(
          'Open candidate task for bank-sender@example.test and Example Company.',
          otherTaskUrl,
        ),
      ],
      candidateIssueUrl: otherTaskUrl,
      expectedCommentUrl: otherTaskUrl,
      expectedIssueUrl: otherTaskUrl,
      expectedCreateCount: 0,
    },
    {
      name: 'unlinked record creates no task and records nowhere',
      referencedMessage: message({
        messageId: 'record-unlinked-referenced',
        conversationId: 'record-unlinked-conversation-a',
        body: 'Notice without a linked task.',
      }),
      referencingMessage: message({
        messageId: 'record-unlinked-referencing',
        conversationId: 'record-unlinked-conversation-b',
        body: 'Same-event notice without a linked task.',
      }),
      linkedTasks: [],
      candidateIssueUrl: null,
      expectedCommentUrl: null,
      expectedIssueUrl: null,
      expectedCreateCount: 0,
    },
  ];

  it.each(recordSameEventWithoutTaskCases)(
    'keeps a linked task for a record naming an unresolved same-event message: $name',
    async (testCase) => {
      const result = await runWith({
        messages: [testCase.referencedMessage, testCase.referencingMessage],
        linkedTasks: testCase.linkedTasks,
        mentionedTasks: testCase.mentionedTasks,
        judgements: [
          {
            messageId: testCase.referencedMessage.messageId,
            category: 'ignore',
          },
          {
            messageId: testCase.referencingMessage.messageId,
            category: 'record',
            candidateIssueUrl: testCase.candidateIssueUrl,
            sameEventMessageId: testCase.referencedMessage.messageId,
          },
        ],
      });

      expect(result.createTask).toHaveBeenCalledTimes(
        testCase.expectedCreateCount,
      );
      if (testCase.expectedCommentUrl === null)
        expect(result.commentOnTask).not.toHaveBeenCalled();
      else
        expect(result.commentOnTask).toHaveBeenCalledWith(
          testCase.expectedCommentUrl,
          expect.stringContaining(testCase.referencingMessage.body),
        );
      expect(result.execution.outcomes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            messageKey: `gmail:${testCase.referencingMessage.messageId}`,
            ...(testCase.expectedIssueUrl === null
              ? {}
              : { issueUrl: testCase.expectedIssueUrl }),
          }),
        ]),
      );
    },
  );
});
