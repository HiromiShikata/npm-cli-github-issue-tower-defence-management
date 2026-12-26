import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { INBOUND_TRIAGE_BATCH_MAX_MESSAGES } from '../services/inboundMessage/inboundTriage';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const message = (
  messageId: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: `thread-${messageId}`,
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
  ...overrides,
});

const task = (number: number): CandidateTask => ({
  issueUrl: `https://github.com/o/r/issues/${number}`,
  title: `Task ${number}`,
});

const messageCount = INBOUND_TRIAGE_BATCH_MAX_MESSAGES + 1;

describe('ProcessInboundMessagesUseCase triage batches', () => {
  it('reports triage batches in delivery order while a later batch may start searching', async () => {
    const events: string[] = [];
    let releaseFirstReport!: () => void;
    const firstReportGate = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      releaseFirstReport = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: async () => [],
      searchOpenTasksMentioningAny: async (
        _repository: { taskRepository: string; projectUrl: string },
        identifiers: string[],
      ) => {
        events.push(`search ${identifiers.join(',')}`);
        return [];
      },
      searchOpenTasksRecordingConversation: async () => [],
      searchOpenTasksMentioningSentMessages: async () => [],
      taskRecordsConversation: async () => true,
      findTaskByExactTitleUpdatedSince: async () => null,
      commentOnTask: async () => undefined,
      createTask: async () => task(99),
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async () => false,
      markProcessed: async () => undefined,
    };
    const triageRepository: InboundTriageRepository = {
      runTriage: async ({ prompt }: { prompt: string }) => {
        events.push('triage');
        if (events.filter((event) => event === 'triage').length === 2)
          releaseFirstReport();
        return {
          rawText: JSON.stringify({
            judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
              ([, messageId]) => ({ messageId, category: 'ignore' }),
            ),
          }),
          inputTokens: 1,
          outputTokens: 1,
        };
      },
    };
    const useCase = new ProcessInboundMessagesUseCase({
      taskRepository,
      processedStateRepository,
      threadIdOfRfcMessageId: async () => null,
      triageRepository,
    });
    const messages = Array.from({ length: messageCount }, (_, index) =>
      message(`m${index + 1}`, { body: `ID: ${100001 + index}` }),
    );

    await useCase.execute({
      project,
      triageModel: 'triage-model',
      criteriaText: 'criteria',
      messages,
      reserveNewTask: () => true,
      onBatchOutcomes: async (batch) => {
        if (batch.messages[0]?.messageId === 'm1') await firstReportGate;
        events.push(
          `batch ${batch.messages.map((m) => m.messageId).join(',')}`,
        );
      },
    });

    expect(events).toEqual([
      'search 100001',
      'search 100002',
      'search 100003',
      'triage',
      'search 100004',
      'triage',
      'batch m1,m2,m3',
      'batch m4',
    ]);
  });
});
