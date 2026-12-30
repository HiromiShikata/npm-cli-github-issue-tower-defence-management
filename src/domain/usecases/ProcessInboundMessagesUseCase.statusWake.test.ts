import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundWorkNeedGateRepository } from './adapter-interfaces/InboundWorkNeedGateRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/1',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const ordinaryTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/41',
  title: 'Quarterly Planning Sync follow-up',
};

const counterpartyMessage = (): InboundMessage => ({
  messageId: 'counterparty-message-1',
  channel: 'gmail',
  conversationId: 'counterparty-conversation-1',
  senderAddress: 'buyer@client-domain.test',
  senderDisplayName: 'Buyer Person',
  sentAtIso: '2026-12-29T02:00:00Z',
  subject: 'Quarterly Planning Sync follow-up',
  body: 'Could you confirm the date?',
  labelIds: [],
  isSentByMailbox: false,
});

type GateReply = {
  workNeeded: boolean;
  writtenByPerson?: boolean;
  category?: string;
};

const runOnce = async (options: {
  gateReply: GateReply;
  statusWakeRun: jest.Mock;
}) => {
  const triageReply = {
    judgements: [
      {
        messageId: counterpartyMessage().messageId,
        category: 'record',
        candidateIssueUrl: ordinaryTask.issueUrl,
      },
    ],
  };
  const triage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => ({
    rawText: JSON.stringify(triageReply),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const gate = jest.fn<
    ReturnType<InboundWorkNeedGateRepository['judge']>,
    Parameters<InboundWorkNeedGateRepository['judge']>
  >(async () => ({
    text: JSON.stringify({
      ...options.gateReply,
      duty: 'none',
      reason: 'No work needed',
      category: options.gateReply.category ?? 'ignore',
    }),
    inputTokens: 1,
    outputTokens: 1,
    latencyMs: 0,
  }));
  const processed = new Set<string>();
  const commentOnTask = jest.fn(async () => undefined);
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => [ordinaryTask]),
    searchOpenTasksRecordingConversation: jest.fn(async () => [ordinaryTask]),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask: jest.fn(async () => ordinaryTask),
  };
  const useCase = new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository: { runTriage: triage },
    processedStateRepository: {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys: string[]) => {
        keys.forEach((key) => processed.add(key));
      },
    } satisfies InboundProcessedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    workNeedGate: {
      repository: { judge: gate },
      config: { model: 'gate-model', skillsDirectoryPath: '/unused-skills' },
      readDutiesText: () => 'none: no work',
      decisionLog: { append: async () => undefined },
      skippedMessageLog: { append: async () => undefined },
    },
    inboundStatusWake: { run: options.statusWakeRun },
  });
  const result = await useCase.execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [counterpartyMessage()],
    reserveNewTask: () => true,
  });
  return { result, commentOnTask, processed };
};

describe('ProcessInboundMessagesUseCase status wake after a message comment', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('wakes the commented item with the model answer when the gate says no work is needed', async () => {
    const statusWakeRun = jest.fn(async () => ({ kind: 'woken' }));
    const fakes = await runOnce({
      gateReply: { workNeeded: false, writtenByPerson: true },
      statusWakeRun,
    });

    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      ordinaryTask.issueUrl,
      expect.stringContaining('Sender:'),
    );
    expect(statusWakeRun).toHaveBeenCalledWith(
      expect.objectContaining({
        issueUrl: ordinaryTask.issueUrl,
        personToUs: true,
      }),
    );
  });

  it.each([
    { workNeeded: true },
    { workNeeded: false, category: 'record' },
    { workNeeded: false, category: 'ignore' },
  ])(
    'does not wake the item when the gate reply lacks the field: %o',
    async (gateReply) => {
      const errorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const statusWakeRun = jest.fn(async () => ({ kind: 'skipped' }));
      await runOnce({ gateReply, statusWakeRun });

      expect(statusWakeRun).toHaveBeenCalledWith(
        expect.objectContaining({
          issueUrl: ordinaryTask.issueUrl,
          personToUs: false,
        }),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('writtenByPerson'),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining(ordinaryTask.issueUrl),
      );
    },
  );

  it('passes a null model answer through and logs it when the gate gives no usable reply', async () => {
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const statusWakeRun = jest.fn(async () => ({ kind: 'skipped' }));
    await runOnce({
      gateReply: { workNeeded: false, category: 'unknown' },
      statusWakeRun,
    });

    expect(statusWakeRun).toHaveBeenCalledWith(
      expect.objectContaining({ personToUs: false }),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('no model answer'),
    );
  });

  it('keeps the message comment once and surfaces a failed status write', async () => {
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const statusWakeRun = jest.fn(async () => {
      throw new Error('GitHub refused the Status write');
    });
    const fakes = await runOnce({
      gateReply: { workNeeded: false, writtenByPerson: true },
      statusWakeRun,
    });

    expect(fakes.commentOnTask).toHaveBeenCalledTimes(1);
    expect(fakes.processed.size).toBeGreaterThan(0);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('GitHub refused the Status write'),
    );
  });
});
