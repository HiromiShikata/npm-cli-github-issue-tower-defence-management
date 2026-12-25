import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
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

describe('ProcessInboundMessagesUseCase overlapping executions', () => {
  it('keeps one task when the same matter arrives in overlapping pulls', async () => {
    const processed = new Set<string>();
    const triage = jest.fn(async ({ prompt }: { prompt: string }) => ({
      rawText: JSON.stringify({
        judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
          ([, messageId]) => ({
            messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          }),
        ),
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
    let firstCreateRelease!: () => void;
    let markFirstCreateEntered!: () => void;
    const firstCreateEntered = new Promise<void>((resolve) => {
      markFirstCreateEntered = resolve;
    });
    const firstCreateGate = new Promise<void>((resolve) => {
      firstCreateRelease = resolve;
    });
    let createdTasks: Array<{
      issueUrl: string;
      title: string;
    }> = [];
    let createCount = 0;
    const commentOnTask = jest.fn(async () => undefined);
    const createTask = jest.fn(async () => {
      createCount += 1;
      if (createCount === 1) {
        markFirstCreateEntered();
        await firstCreateGate;
      }
      const createdTask = {
        issueUrl: `https://github.com/example-owner/example-tasks/issues/${createCount}`,
        title: 'Matter task',
      };
      createdTasks = [...createdTasks, createdTask];
      return createdTask;
    });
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
    const useCase = () =>
      new ProcessInboundMessagesUseCase({
        triageRepository: { runTriage: triage },
        taskRepository,
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
      });
    const input = (inboundMessage: InboundMessage) => ({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [inboundMessage],
      reserveNewTask: () => true,
    });

    const firstExecution = useCase().execute(input(message('m1')));
    await firstCreateEntered;
    const secondExecution = useCase().execute(
      input(message('m2', { body: 'Matter update arrived again.' })),
    );
    await secondExecution;
    firstCreateRelease();
    await firstExecution;

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(commentOnTask).toHaveBeenCalledWith(
      'https://github.com/example-owner/example-tasks/issues/1',
      expect.any(String),
    );
  });
});
