import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 10,
};

const message = (
  messageId: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: 'same-matter-thread',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-25T00:00:00Z',
  subject: 'Matter update',
  body: 'Matter update requires action.',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

describe('ProcessInboundMessagesUseCase same matter within one cycle', () => {
  it('does not create a second task for the same matter in a later batch', async () => {
    const processed = new Set<string>();
    const createdTasks: Array<{
      issueUrl: string;
      title: string;
    }> = [];
    const triage = jest.fn(async ({ prompt }: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
          ([, messageId]) => ({
            messageId,
            category: messageId === 'm4' ? 'record' : 'action',
            candidateIssueUrl:
              messageId === 'm4'
                ? 'https://github.com/example-owner/example-tasks/issues/1'
                : 'new',
          }),
        ),
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    const createTask = jest.fn(async () => {
      const createdTask = {
        issueUrl: `https://github.com/example-owner/example-tasks/issues/${createdTasks.length + 1}`,
        title: 'Matter task',
      };
      createdTasks.push(createdTask);
      return createdTask;
    });
    const commentOnTask = jest.fn(async () => undefined);
    const searchOpenTasks = jest.fn(async () => createdTasks);
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: searchOpenTasks,
      searchOpenTasksRecordingConversation: searchOpenTasks,
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask,
      createTask,
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    };
    const useCase = new ProcessInboundMessagesUseCase({
      triageRepository: { runTriage: triage },
      taskRepository,
      processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
    });

    await useCase.execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [
        message('m1'),
        message('m2', {
          conversationId: 'other-matter-thread',
          senderAddress: 'other@example.com',
          subject: 'Other matter',
          body: 'Other matter requires action.',
        }),
        message('m3', {
          conversationId: 'third-matter-thread',
          senderAddress: 'third@example.com',
          subject: 'Third matter',
          body: 'Third matter requires action.',
        }),
        message('m4', { body: 'Matter update arrived later.' }),
      ],
      reserveNewTask: () => true,
    });

    expect(createTask).toHaveBeenCalledTimes(3);
    expect(commentOnTask).toHaveBeenCalledWith(
      'https://github.com/example-owner/example-tasks/issues/1',
      expect.any(String),
    );
  });
});
