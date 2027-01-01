import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { InboundSearchRateLimitError } from '../services/inboundMessage/inboundSearchRateLimit';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'owner/repository',
  projectUrl: 'https://github.com/users/owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: ['Label_2'],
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

type Fakes = {
  triage: jest.Mock;
  search: jest.Mock;
  processed: Set<string>;
  markProcessed: jest.Mock;
};

const fakesWith = (overrides: Partial<Fakes> = {}): Fakes => {
  const processed = new Set<string>();
  return {
    triage: jest.fn(async () => ({
      rawText: '{"judgements":[]}',
      inputTokens: 1,
      outputTokens: 1,
    })),
    search: jest.fn(async () => []),
    processed,
    markProcessed: jest.fn(async (keys: string[]) => {
      keys.forEach((key) => processed.add(key));
    }),
    ...overrides,
  };
};

const useCaseWith = (fakes: Fakes) => {
  const triageRepository: InboundTriageRepository = {
    runTriage: fakes.triage,
  };
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    taskRecordsConversation: jest.fn(async () => true),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => ({
      issueUrl: 'https://example.test/issues/1',
      title: 'new task',
    })),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => fakes.processed.has(key),
    markProcessed: fakes.markProcessed,
  };
  return new ProcessInboundMessagesUseCase({
    triageRepository,
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
  });
};

const execute = (
  useCase: ProcessInboundMessagesUseCase,
  messages: InboundMessage[],
  onMessageSucceeded: (messageKey: string) => void,
  reserveNewTask: () => boolean,
) =>
  useCase.execute({
    project,
    triageModel: 'model',
    criteriaText: 'criteria',
    messages,
    reserveNewTask,
    onMessageSucceeded,
  });

describe('ProcessInboundMessagesUseCase success callback', () => {
  it('invokes the callback for each successful triaged message before execution ends', async () => {
    let secondTriageStarted: (() => void) | undefined;
    let releaseSecondTriage: (() => void) | undefined;
    let resolveFirstBatchSucceeded: (() => void) | undefined;
    const secondTriageStartedPromise = new Promise<void>((resolve) => {
      secondTriageStarted = resolve;
    });
    const secondTriageReleasePromise = new Promise<void>((resolve) => {
      releaseSecondTriage = resolve;
    });
    const firstBatchSucceededPromise = new Promise<void>((resolve) => {
      resolveFirstBatchSucceeded = resolve;
    });
    const fakes = fakesWith({
      triage: jest
        .fn()
        .mockResolvedValueOnce({
          rawText: JSON.stringify({
            judgements: [
              { messageId: 'm1', category: 'action', candidateIssueUrl: 'new' },
              { messageId: 'm2', category: 'action', candidateIssueUrl: 'new' },
              { messageId: 'm3', category: 'action', candidateIssueUrl: 'new' },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        })
        .mockImplementationOnce(async () => {
          secondTriageStarted?.();
          await secondTriageReleasePromise;
          return {
            rawText: JSON.stringify({
              judgements: [
                {
                  messageId: 'm4',
                  category: 'action',
                  candidateIssueUrl: 'new',
                },
              ],
            }),
            inputTokens: 1,
            outputTokens: 1,
          };
        }),
    });
    const succeeded: string[] = [];
    const execution = execute(
      useCaseWith(fakes),
      [message('m1'), message('m2'), message('m3'), message('m4')],
      (messageKey) => {
        succeeded.push(messageKey);
        if (succeeded.length === 3) {
          resolveFirstBatchSucceeded?.();
        }
      },
      () => true,
    );

    await secondTriageStartedPromise;
    await firstBatchSucceededPromise;
    expect(succeeded).toEqual(['gmail:m1', 'gmail:m2', 'gmail:m3']);

    releaseSecondTriage?.();
    const result = await execution;

    expect(result.outcomes).toHaveLength(4);
    expect(succeeded).toEqual(['gmail:m1', 'gmail:m2', 'gmail:m3', 'gmail:m4']);
  });

  it('invokes the callback for a message completed without failure', async () => {
    const fakes = fakesWith();
    const succeeded: string[] = [];

    const result = await execute(
      useCaseWith(fakes),
      [message('m1', { labelIds: ['Label_2'] })],
      (messageKey) => succeeded.push(messageKey),
      () => true,
    );

    expect(result.outcomes).toEqual([
      { messageKey: 'gmail:m1', outcome: 'skipped', reason: 'skipLabel' },
    ]);
    expect(succeeded).toEqual(['gmail:m1']);
  });

  it.each([
    {
      name: 'failed',
      setup: () =>
        fakesWith({
          triage: jest.fn(async () => {
            throw new Error('triage failed');
          }),
        }),
      reserveNewTask: () => true,
    },
    {
      name: 'unjudged',
      setup: () => fakesWith(),
      reserveNewTask: () => true,
    },
    {
      name: 'rate limited',
      setup: () =>
        fakesWith({
          triage: jest.fn(async () => ({
            rawText:
              '{"judgements":[{"messageId":"m1","category":"action","candidateIssueUrl":"new"}]}',
            inputTokens: 1,
            outputTokens: 1,
          })),
        }),
      reserveNewTask: () => false,
    },
    {
      name: 'search rate limited',
      setup: () =>
        fakesWith({
          search: jest.fn(async () => {
            throw new InboundSearchRateLimitError('quota', null);
          }),
        }),
      reserveNewTask: () => true,
    },
  ])(
    'does not invoke the callback for a $name outcome',
    async ({ setup, reserveNewTask }) => {
      const succeeded: string[] = [];

      const result = await execute(
        useCaseWith(setup()),
        [message('m1')],
        (messageKey) => succeeded.push(messageKey),
        reserveNewTask,
      );

      expect(result.outcomes[0]?.outcome).toBeDefined();
      expect(succeeded).toEqual([]);
    },
  );
});
