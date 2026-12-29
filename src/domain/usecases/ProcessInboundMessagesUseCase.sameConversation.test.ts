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

const message = (input: {
  messageId: string;
  senderAddress: string;
  conversationId: string;
  sentAtIso?: string;
}): InboundMessage => ({
  messageId: input.messageId,
  channel: 'gmail',
  conversationId: input.conversationId,
  senderAddress: input.senderAddress,
  senderDisplayName: null,
  sentAtIso: input.sentAtIso ?? '2026-12-25T00:00:00Z',
  subject: 'Sign-in notice',
  body: `Notice body of ${input.messageId}.`,
  labelIds: [],
  isSentByMailbox: false,
});

const inboundTaskBody = (input: {
  senderAddress: string;
  conversationId: string;
}): string =>
  [
    'Created from an inbound message by the inbound message ingest.',
    '',
    `Sender: ${input.senderAddress}`,
    'Sent at (UTC): 2026-12-25T00:00:00Z',
    'Channel: gmail',
    `Conversation id: ${input.conversationId}`,
    'Subject: Sign-in notice',
    '',
    'Earlier notice body.',
  ].join('\n');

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
  }).execute({
    project,
    triageModel: 'model',
    criteriaText: 'criteria',
    messages: input.messages,
    reserveNewTask: () => true,
  });

const everyMessageIsNewTask = (messageIds: string[]) =>
  jest.fn(async () => ({
    rawText: JSON.stringify({
      judgements: messageIds.map((messageId) => ({
        messageId,
        category: 'action',
        candidateIssueUrl: 'new',
      })),
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));

const messageIsRecordedOnTask = (messageId: string) =>
  jest.fn(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId,
          category: 'record',
          candidateIssueUrl: ISSUE_URL,
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));

const ISSUE_URL = 'https://github.com/example-org/example-tasks/issues/51';

describe('ProcessInboundMessagesUseCase same sender in the same conversation', () => {
  it('creates a task for each action in the same conversation', async () => {
    const createTask = jest.fn(async () => ({
      issueUrl: ISSUE_URL,
      title: 'Sign-in task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = everyMessageIsNewTask(['first', 'second']);

    await executeWith({
      messages: [
        message({
          messageId: 'first',
          senderAddress: 'service@example.com',
          conversationId: 'thread-a',
        }),
        message({
          messageId: 'second',
          senderAddress: 'service@example.com',
          conversationId: 'thread-a',
          sentAtIso: '2026-12-25T00:00:05Z',
        }),
      ],
      runTriage,
      taskRepository: repositoryOf({ createTask, commentOnTask }),
    });

    expect(createTask).toHaveBeenCalledTimes(2);
    expect(commentOnTask).not.toHaveBeenCalled();
  });

  it('records a notice on the open task an earlier run created for the same sender and conversation without judging it a new task', async () => {
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/99',
      title: 'Unexpected task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = messageIsRecordedOnTask('later');

    await executeWith({
      messages: [
        message({
          messageId: 'later',
          senderAddress: 'service@example.com',
          conversationId: 'thread-a',
          sentAtIso: '2026-12-25T06:00:00Z',
        }),
      ],
      runTriage,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
          tasks: [
            {
              issueUrl: ISSUE_URL,
              title: 'Earlier sign-in task',
              body: inboundTaskBody({
                senderAddress: 'service@example.com',
                conversationId: 'thread-a',
              }),
            },
          ],
          commentLookupFailures: [],
        })),
      }),
    });

    expect(createTask).not.toHaveBeenCalled();
    expect(commentOnTask).toHaveBeenCalledWith(
      ISSUE_URL,
      expect.stringContaining('Notice body of later.'),
    );
  });

  it('keeps a new task for the same sender in a different conversation', async () => {
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/52',
      title: 'Second sign-in task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = everyMessageIsNewTask(['other']);

    await executeWith({
      messages: [
        message({
          messageId: 'other',
          senderAddress: 'service@example.com',
          conversationId: 'thread-b',
        }),
      ],
      runTriage,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
          tasks: [
            {
              issueUrl: ISSUE_URL,
              title: 'Earlier sign-in task',
              body: inboundTaskBody({
                senderAddress: 'service@example.com',
                conversationId: 'thread-a',
              }),
            },
          ],
          commentLookupFailures: [],
        })),
      }),
    });

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).not.toHaveBeenCalledWith(
      ISSUE_URL,
      expect.anything(),
    );
  });

  it('keeps a new task for a different sender in the same conversation', async () => {
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/53',
      title: 'Other sender task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = everyMessageIsNewTask(['other']);

    await executeWith({
      messages: [
        message({
          messageId: 'other',
          senderAddress: 'different@example.com',
          conversationId: 'thread-a',
        }),
      ],
      runTriage,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
          tasks: [
            {
              issueUrl: ISSUE_URL,
              title: 'Earlier sign-in task',
              body: inboundTaskBody({
                senderAddress: 'service@example.com',
                conversationId: 'thread-a',
              }),
            },
          ],
          commentLookupFailures: [],
        })),
      }),
    });

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).not.toHaveBeenCalledWith(
      ISSUE_URL,
      expect.anything(),
    );
  });
  it('records the first notice and creates a task for a later action in the same conversation', async () => {
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/60',
      title: 'Other task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = jest.fn(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: 'first',
            category: 'record',
            candidateIssueUrl: ISSUE_URL,
          },
          { messageId: 'second', category: 'action', candidateIssueUrl: 'new' },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));

    await executeWith({
      messages: [
        message({
          messageId: 'first',
          senderAddress: 'service@example.com',
          conversationId: 'thread-a',
        }),
        message({
          messageId: 'second',
          senderAddress: 'service@example.com',
          conversationId: 'thread-a',
          sentAtIso: '2026-12-25T00:00:05Z',
        }),
      ],
      runTriage,
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
          tasks: [
            {
              issueUrl: ISSUE_URL,
              title: 'Earlier sign-in task',
              body: inboundTaskBody({
                senderAddress: 'service@example.com',
                conversationId: 'thread-a',
              }),
            },
          ],
          commentLookupFailures: [],
        })),
      }),
    });

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      ISSUE_URL,
      expect.stringContaining('Notice body of first.'),
    );
    expect(commentOnTask).not.toHaveBeenCalledWith(
      ISSUE_URL,
      expect.stringContaining('Notice body of second.'),
    );
  });
  it('creates separate tasks when same-conversation actions are listed out of order', async () => {
    const createTask = jest.fn(async () => ({
      issueUrl: ISSUE_URL,
      title: 'Sign-in task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const runTriage = everyMessageIsNewTask(['second', 'first']);

    await executeWith({
      messages: [
        message({
          messageId: 'second',
          senderAddress: 'service@example.com',
          conversationId: 'thread-a',
          sentAtIso: '2026-12-25T00:00:05Z',
        }),
        message({
          messageId: 'first',
          senderAddress: 'service@example.com',
          conversationId: 'thread-a',
        }),
      ],
      runTriage,
      taskRepository: repositoryOf({ createTask, commentOnTask }),
    });

    expect(createTask).toHaveBeenCalledTimes(2);
    expect(commentOnTask).not.toHaveBeenCalled();
  });
});
