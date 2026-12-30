import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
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

const message = (messageId: string): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: `conversation-${messageId}`,
  senderAddress: `${messageId}@example.com`,
  senderDisplayName: null,
  sentAtIso: '2026-12-25T00:00:00Z',
  subject: 'Payment notice',
  body: 'Payment of 12.34 at 2026-12-25T00:00:00Z.',
  labelIds: [],
  isSentByMailbox: false,
});

const repositoryOf = (input: {
  createTask: jest.Mock;
  commentOnTask: jest.Mock;
  searchOpenTasksCreatedFromInboundSince?: jest.Mock;
}): InboundTaskRepository => ({
  searchOpenTasksMentioning: jest.fn(async () => []),
  searchOpenTasksRecordingConversation: jest.fn(async () => []),
  findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
  commentOnTask: input.commentOnTask,
  createTask: input.createTask,
  ...(input.searchOpenTasksCreatedFromInboundSince === undefined
    ? {}
    : {
        searchOpenTasksCreatedFromInboundSince:
          input.searchOpenTasksCreatedFromInboundSince,
      }),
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
    skippedMessageLog: { append: jest.fn(async () => undefined) },
    triageRepository: { runTriage: input.runTriage },
    taskRepository: input.taskRepository,
    processedStateRepository: processedStateRepository(input.markProcessed),
    threadIdOfRfcMessageId: jest.fn(async () => null),
  }).execute({
    project,
    triageModel: 'model',
    criteriaText: 'criteria',
    messages: input.messages,
    reserveNewTask: () => true,
  });

describe('ProcessInboundMessagesUseCase same-event grouping', () => {
  it('records a later judgement on the task created by the referenced message', async () => {
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/31',
      title: 'Payment task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = jest.fn(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: 'second',
            category: 'record',
            sameEventMessageId: 'first',
          },
          { messageId: 'first', category: 'action', candidateIssueUrl: 'new' },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));

    await executeWith({
      messages: [message('first'), message('second')],
      runTriage,
      taskRepository: repositoryOf({ createTask, commentOnTask }),
    });

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      'https://github.com/example-org/example-tasks/issues/31',
      expect.stringContaining('Payment of 12.34'),
    );
  });

  it('judges a batch again with the tasks an earlier batch of the same run created', async () => {
    const createdTasks: Array<{ issueUrl: string; title: string }> = [];
    const createTask = jest.fn(async () => {
      const task = {
        issueUrl: `https://github.com/example-org/example-tasks/issues/${createdTasks.length + 40}`,
        title: 'Payment task',
      };
      createdTasks.push(task);
      return task;
    });
    const commentOnTask = jest.fn(async () => undefined);
    const prompts: string[] = [];
    const runTriage = jest.fn(async ({ prompt }: { prompt: string }) => {
      prompts.push(prompt);
      if (prompts.length === 1) {
        await new Promise((resolve) =>
          setImmediate(() => setImmediate(() => setImmediate(resolve))),
        );
        return {
          rawText: JSON.stringify({
            judgements: ['a', 'b', 'c'].map((messageId) => ({
              messageId,
              category: 'action',
              candidateIssueUrl: 'new',
            })),
          }),
          inputTokens: 1,
          outputTokens: 1,
        };
      }
      if (prompts.length === 2) {
        return {
          rawText: JSON.stringify({
            judgements: [
              { messageId: 'd', category: 'action', candidateIssueUrl: 'new' },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        };
      }
      const issueUrl = createdTasks[0]?.issueUrl ?? 'new';
      return {
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'd', category: 'record', candidateIssueUrl: issueUrl },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      };
    });

    await executeWith({
      messages: [message('a'), message('b'), message('c'), message('d')],
      runTriage,
      taskRepository: repositoryOf({ createTask, commentOnTask }),
    });

    expect(prompts).toHaveLength(3);
    expect(prompts[1]).not.toContain(createdTasks[0].issueUrl);
    expect(prompts[2]).toContain(createdTasks[0].issueUrl);
    expect(commentOnTask).toHaveBeenCalledWith(
      createdTasks[0].issueUrl,
      expect.stringContaining('Payment of 12.34'),
    );
    expect(createTask).toHaveBeenCalledTimes(3);
  });

  it('loads inbound tasks from the previous 24 hours once at run start', async () => {
    const recentTask = {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/55',
      title: 'Recent payment task',
      body: 'Created from an inbound message by the inbound message ingest.\n\nPayment of 12.34.',
    };
    const createTask = jest.fn(async () => recentTask);
    const commentOnTask = jest.fn(async () => undefined);
    const searchOpenTasksCreatedFromInboundSince = jest.fn(
      async (_repositoryUrl: string, _createdSinceIso: string) => ({
        tasks: [recentTask],
        commentLookupFailures: [],
      }),
    );
    const runTriage = jest.fn(async (_input: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: 'only',
            category: 'record',
            candidateIssueUrl: recentTask.issueUrl,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    await executeWith({
      messages: [message('only')],
      runTriage,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince,
      }),
    });
    const createdSinceIso =
      searchOpenTasksCreatedFromInboundSince.mock.calls[0][1];

    expect(searchOpenTasksCreatedFromInboundSince).toHaveBeenCalledTimes(1);
    expect(createdSinceIso).toBe('2026-12-24T00:00:00.000Z');
    expect(runTriage.mock.calls[0][0].prompt).toContain(recentTask.issueUrl);
    expect(commentOnTask).toHaveBeenCalledWith(
      recentTask.issueUrl,
      expect.stringContaining('Payment of 12.34'),
    );
    expect(createTask).not.toHaveBeenCalled();
  });

  it('retries an invalid same-event reference strictly and leaves it unjudged when still invalid', async () => {
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/61',
      title: 'Payment task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = jest.fn(async (_input: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: 'only',
            category: 'action',
            candidateIssueUrl: 'new',
            sameEventMessageId: 'only',
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));

    await executeWith({
      messages: [message('only')],
      runTriage,
      taskRepository: repositoryOf({ createTask, commentOnTask }),
    });

    expect(runTriage).toHaveBeenCalledTimes(2);
    expect(runTriage.mock.calls[1][0].prompt).toContain('could not be parsed');
    expect(createTask).not.toHaveBeenCalled();
    expect(commentOnTask).not.toHaveBeenCalled();
  });

  it('uses a referring record judgement own candidate when the referenced message is ignored', async () => {
    const candidate = {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/71',
      title: 'Existing payment task',
    };
    const createTask = jest.fn(async () => candidate);
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = jest.fn(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: 'second',
            category: 'record',
            candidateIssueUrl: candidate.issueUrl,
            sameEventMessageId: 'first',
          },
          { messageId: 'first', category: 'ignore' },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    const taskRepository = repositoryOf({
      createTask,
      commentOnTask,
      searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
        tasks: [candidate],
        commentLookupFailures: [],
      })),
    });

    await executeWith({
      messages: [message('first'), message('second')],
      runTriage,
      taskRepository,
    });

    expect(createTask).not.toHaveBeenCalled();
    expect(commentOnTask).toHaveBeenCalledWith(
      candidate.issueUrl,
      expect.stringContaining('Payment of 12.34'),
    );
  });

  it('does not search previous inbound tasks for an empty run', async () => {
    const searchOpenTasksCreatedFromInboundSince = jest.fn(async () => ({
      tasks: [],
      commentLookupFailures: [],
    }));
    await executeWith({
      messages: [],
      runTriage: jest.fn(),
      taskRepository: repositoryOf({
        createTask: jest.fn(),
        commentOnTask: jest.fn(),
        searchOpenTasksCreatedFromInboundSince,
      }),
    });

    expect(searchOpenTasksCreatedFromInboundSince).not.toHaveBeenCalled();
  });

  it('marks messages failed without creating a task when the previous inbound task search fails', async () => {
    const createTask = jest.fn();
    const commentOnTask = jest.fn();
    const messages = [message('failed-1'), message('failed-2')];
    const runTriage = jest.fn();
    const markProcessed = jest.fn(async () => undefined);
    const searchOpenTasksCreatedFromInboundSince = jest.fn(async () => {
      throw new Error('search failed');
    });

    const result = await executeWith({
      messages,
      runTriage,
      markProcessed,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince,
      }),
    });

    expect(result.outcomes).toHaveLength(messages.length);
    for (const outcome of result.outcomes) {
      expect(outcome.outcome).toBe('failed');
      if (outcome.outcome === 'failed')
        expect(outcome.reason).toContain('search failed');
    }
    expect(runTriage).not.toHaveBeenCalled();
    expect(markProcessed).not.toHaveBeenCalled();
    expect(createTask).not.toHaveBeenCalled();
    expect(commentOnTask).not.toHaveBeenCalled();
  });

  it('fails only the message linked to a failed recent task and triages unrelated messages', async () => {
    const failedTask = {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/72',
      title: 'Failed recent task',
      body: [
        'Created from an inbound message by the inbound message ingest.',
        '',
        'Sender: linked@example.com',
        'Sent at (UTC): 2026-12-24T23:00:00Z',
        'Channel: gmail',
        'Conversation id: conversation-linked',
        'Subject: Payment notice',
        '',
        'Issue body only.',
      ].join('\n'),
    };
    const linkedMessage = {
      ...message('linked'),
      conversationId: 'conversation-linked',
    };
    const unrelatedMessage = message('unrelated');
    const createTask = jest.fn();
    const commentOnTask = jest.fn();
    const prompts: string[] = [];
    const runTriage = jest.fn(async ({ prompt }: { prompt: string }) => {
      prompts.push(prompt);
      return {
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'unrelated',
              category: 'ignore',
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      };
    });
    const searchOpenTasksCreatedFromInboundSince = jest.fn(async () => ({
      tasks: [],
      commentLookupFailures: [
        { task: failedTask, reason: 'comment lookup failed' },
      ],
    }));

    const result = await executeWith({
      messages: [linkedMessage, unrelatedMessage],
      runTriage,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince,
      }),
    });

    const linkedOutcome = result.outcomes.find(
      (outcome) => outcome.messageKey === 'gmail:linked',
    );
    expect(linkedOutcome?.outcome).toBe('failed');
    if (linkedOutcome?.outcome === 'failed') {
      expect(linkedOutcome.reason).toContain(failedTask.issueUrl);
      expect(linkedOutcome.reason).toContain('comment lookup failed');
    }
    const unrelatedOutcome = result.outcomes.find(
      (outcome) => outcome.messageKey === 'gmail:unrelated',
    );
    expect(unrelatedOutcome?.outcome).toBe('ignored');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(failedTask.issueUrl);
    expect(prompts[0]).toContain('Issue body only.');
    expect(createTask).not.toHaveBeenCalled();
    expect(commentOnTask).not.toHaveBeenCalled();
  });

  it('ignores invalid sent times when computing the recent-task search window', async () => {
    const invalidMessage = { ...message('invalid'), sentAtIso: 'not-a-date' };
    const validMessage = {
      ...message('valid'),
      sentAtIso: '2026-12-25T03:00:00Z',
    };
    const searchOpenTasksCreatedFromInboundSince = jest.fn(async () => ({
      tasks: [],
      commentLookupFailures: [],
    }));
    const runTriage = jest.fn(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: 'valid',
            category: 'ignore',
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));

    const result = await executeWith({
      messages: [invalidMessage, validMessage],
      runTriage,
      taskRepository: repositoryOf({
        createTask: jest.fn(),
        commentOnTask: jest.fn(),
        searchOpenTasksCreatedFromInboundSince,
      }),
    });

    const validOutcome = result.outcomes.find(
      (outcome) => outcome.messageKey === 'gmail:valid',
    );
    expect(validOutcome?.outcome).toBe('ignored');
    expect(searchOpenTasksCreatedFromInboundSince).toHaveBeenCalledWith(
      project.taskRepository,
      '2026-12-24T03:00:00.000Z',
    );
  });
});
