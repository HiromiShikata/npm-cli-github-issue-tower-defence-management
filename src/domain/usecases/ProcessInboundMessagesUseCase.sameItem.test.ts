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

const ISSUE_URL = 'https://github.com/example-org/example-tasks/issues/51';

const message = (input: {
  messageId: string;
  conversationId: string;
  body: string;
}): InboundMessage => ({
  messageId: input.messageId,
  channel: 'gmail',
  conversationId: input.conversationId,
  senderAddress: 'listing@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-26T04:46:10Z',
  subject: 'New listing published',
  body: input.body,
  labelIds: [],
  isSentByMailbox: false,
});

const repositoryOf = (input: {
  createTask: jest.Mock;
  commentOnTask: jest.Mock;
  searchOpenTasksMentioning: jest.Mock;
}): InboundTaskRepository => ({
  searchOpenTasksMentioning: input.searchOpenTasksMentioning,
  searchOpenTasksRecordingConversation: jest.fn(async () => []),
  findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
  commentOnTask: input.commentOnTask,
  createTask: input.createTask,
  searchOpenTasksCreatedFromInboundSince: jest.fn(async () => ({
    tasks: [],
    commentLookupFailures: [],
  })),
});

const processedStateRepository = (): InboundProcessedStateRepository => ({
  isProcessed: async () => false,
  markProcessed: async () => undefined,
});

const executeWith = (input: {
  messages: InboundMessage[];
  taskRepository: InboundTaskRepository;
}) =>
  new ProcessInboundMessagesUseCase({
    triageRepository: {
      runTriage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: input.messages.map((item) => ({
            messageId: item.messageId,
            category: item.messageId === 'republished' ? 'record' : 'action',
            candidateIssueUrl:
              item.messageId === 'republished' ? ISSUE_URL : 'new',
          })),
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    },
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

describe('ProcessInboundMessagesUseCase same item in a notice from the same sender', () => {
  it('records a notice about an item on the open task that already recorded a notice about the same item', async () => {
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/900',
      title: 'Unexpected task',
    }));
    const commentOnTask = jest.fn(async () => undefined);
    const searchOpenTasksMentioning = jest.fn(
      async (
        _taskRepository: string,
        searchText: string,
        options?: { includeComments?: boolean },
      ) =>
        searchText === 'https://shop.example.com/items/104517' &&
        options?.includeComments === true
          ? [
              {
                issueUrl: ISSUE_URL,
                title: 'Listing task',
                body: 'Earlier listing task: https://shop.example.com/items/104517',
              },
            ]
          : [],
    );

    await executeWith({
      messages: [
        message({
          messageId: 'republished',
          conversationId: 'thread-republished',
          body: 'Listing republished: https://shop.example.com/items/104517>',
        }),
      ],
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksMentioning,
      }),
    });

    expect(createTask).not.toHaveBeenCalled();
    expect(commentOnTask).toHaveBeenCalledWith(
      ISSUE_URL,
      expect.stringContaining('Listing republished'),
    );
  });

  it('creates a new task for a notice whose item no open task has recorded', async () => {
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-org/example-tasks/issues/901',
      title: 'New listing',
    }));
    const commentOnTask = jest.fn(async () => undefined);

    await executeWith({
      messages: [
        message({
          messageId: 'other-item',
          conversationId: 'thread-other',
          body: 'Listing: https://shop.example.com/items/104518>',
        }),
      ],
      taskRepository: repositoryOf({
        createTask,
        commentOnTask,
        searchOpenTasksMentioning: jest.fn(async () => []),
      }),
    });

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).not.toHaveBeenCalled();
  });
});
