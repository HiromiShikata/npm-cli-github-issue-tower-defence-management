import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { withDistinctiveNameExtraction } from './inboundTriageTestHelper';
import {
  INBOUND_SLOW_CANDIDATE_LOOKUP_MILLISECONDS,
  ProcessInboundMessagesUseCase,
} from './ProcessInboundMessagesUseCase';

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

const message = (messageId: string): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: `thread-${messageId}`,
  senderAddress: `${messageId}@example.com`,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: `subject ${messageId}`,
  body: `body ${messageId}`,
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
});

const flushPromises = async (): Promise<void> => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

type Harness = {
  useCase: ProcessInboundMessagesUseCase;
  processedKeys: Set<string>;
  triageCalls: string[][];
  gateCalls: string[];
  searchCalls: string[];
  releaseSlowLookup: () => void;
};

const harnessWithDelays = (
  delayOf: (messageId: string) => number,
  actionMessageIds: Set<string> = new Set(),
  withWorkNeedGate = false,
): Harness => {
  const processedKeys = new Set<string>();
  const triageCalls: string[][] = [];
  const gateCalls: string[] = [];
  const searchCalls: string[] = [];
  let releaseSlowLookup: () => void = () => undefined;
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: async (): Promise<CandidateTask[]> => [],
    searchOpenTasksRecordingConversation: async (
      _repository: { taskRepository: string; projectUrl: string },
      conversationId: string,
    ): Promise<CandidateTask[]> => {
      const messageId = conversationId.replace('thread-', '');
      searchCalls.push(messageId);
      if (messageId === 'm1' && delayOf(messageId) < 0)
        await new Promise<void>((resolve) => {
          releaseSlowLookup = resolve;
        });
      else if (delayOf(messageId) > 0)
        await new Promise<void>((resolve) => {
          setTimeout(resolve, delayOf(messageId));
        });
      return [];
    },
    findTaskByExactTitleUpdatedSince: async () => null,
    commentOnTask: async () => undefined,
    createTask: async () => ({
      issueUrl: 'https://github.com/example/tasks/issues/99',
      title: 'Task 99',
    }),
  };
  const triageRepository: InboundTriageRepository = {
    runTriage: withDistinctiveNameExtraction(
      async ({ prompt }: { prompt: string }) => {
        const messageIds = [...prompt.matchAll(/messageId: (\S+)/g)].map(
          ([, messageId]) => messageId,
        );
        triageCalls.push(messageIds);
        return {
          rawText: JSON.stringify({
            judgements: messageIds.map((messageId) => ({
              messageId,
              category: actionMessageIds.has(messageId) ? 'action' : 'ignore',
            })),
          }),
          inputTokens: 1,
          outputTokens: 1,
        };
      },
    ),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => processedKeys.has(key),
    markProcessed: async (keys) =>
      keys.forEach((key) => processedKeys.add(key)),
  };
  const dependencies = {
    triageRepository,
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: async () => null,
    skippedMessageLog: { append: async () => undefined },
    ...(withWorkNeedGate
      ? {
          workNeedGate: {
            repository: {
              judge: async ({ userPrompt }: { userPrompt: string }) => {
                gateCalls.push(
                  userPrompt.match(/body (m\d+)/)?.[1] ?? 'unknown',
                );
                return {
                  text: '{"workNeeded":false,"duty":"none","reason":"not needed","category":"ignore"}',
                  inputTokens: 1,
                  outputTokens: 1,
                  latencyMs: 0,
                };
              },
            },
            config: {
              model: 'gate-model',
              skillsDirectoryPath: '/unused-skills',
            },
            readDutiesText: () => 'none: no work',
            decisionLog: { append: async () => undefined },
            skippedMessageLog: { append: async () => undefined },
          },
        }
      : {}),
  };
  return {
    useCase: new ProcessInboundMessagesUseCase(dependencies),
    processedKeys,
    triageCalls,
    gateCalls,
    searchCalls,
    releaseSlowLookup: () => releaseSlowLookup(),
  };
};

describe('ProcessInboundMessagesUseCase slow candidate lookup', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('judges and records the other messages in a three-message poll before releasing the slow lookup', async () => {
    const harness = harnessWithDelays(() => -1);
    const execution = harness.useCase.execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message('m1'), message('m2'), message('m3')],
      reserveNewTask: () => true,
    });

    await flushPromises();
    await jest.advanceTimersByTimeAsync(
      INBOUND_SLOW_CANDIDATE_LOOKUP_MILLISECONDS,
    );
    await flushPromises();

    expect(harness.processedKeys).toEqual(new Set(['gmail:m2', 'gmail:m3']));
    expect(harness.triageCalls.flat()).toEqual(['m2', 'm3']);

    harness.releaseSlowLookup();
    await execution;
    expect(harness.processedKeys).toEqual(
      new Set(['gmail:m1', 'gmail:m2', 'gmail:m3']),
    );
    expect(harness.triageCalls.flat()).toEqual(['m2', 'm3', 'm1']);
  });

  it('records every message in later chunks while the first lookup remains pending', async () => {
    const harness = harnessWithDelays(() => -1);
    const execution = harness.useCase.execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message('m1'), message('m2'), message('m3'), message('m4')],
      reserveNewTask: () => true,
    });

    await flushPromises();
    await jest.advanceTimersByTimeAsync(
      INBOUND_SLOW_CANDIDATE_LOOKUP_MILLISECONDS,
    );
    await flushPromises();

    expect(harness.processedKeys).toEqual(
      new Set(['gmail:m2', 'gmail:m3', 'gmail:m4']),
    );
    expect(harness.triageCalls.flat()).toEqual(['m2', 'm3', 'm4']);

    harness.releaseSlowLookup();
    await execution;
    expect(harness.processedKeys).toEqual(
      new Set(['gmail:m1', 'gmail:m2', 'gmail:m3', 'gmail:m4']),
    );
  });

  it('uses one triage call when three lookups finish at different times below the slow threshold', async () => {
    const delays = new Map([
      ['m1', 100],
      ['m2', 1500],
      ['m3', 1600],
    ]);
    const harness = harnessWithDelays(
      (messageId) => delays.get(messageId) ?? 0,
    );
    const execution = harness.useCase.execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message('m1'), message('m2'), message('m3')],
      reserveNewTask: () => true,
    });

    await flushPromises();
    await jest.advanceTimersByTimeAsync(5000);
    await flushPromises();
    await execution;

    expect(harness.triageCalls).toHaveLength(1);
    expect(harness.triageCalls[0]).toEqual(['m1', 'm2', 'm3']);
  });

  it('judges a deferred message with the work-needed gate exactly once', async () => {
    const harness = harnessWithDelays(() => -1, new Set(['m1']), true);
    const execution = harness.useCase.execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message('m1'), message('m2'), message('m3')],
      reserveNewTask: () => true,
    });

    await flushPromises();
    await jest.advanceTimersByTimeAsync(
      INBOUND_SLOW_CANDIDATE_LOOKUP_MILLISECONDS,
    );
    await flushPromises();
    expect(
      harness.gateCalls.filter((messageId) => messageId === 'm1'),
    ).toHaveLength(1);

    harness.releaseSlowLookup();
    await execution;

    expect(
      harness.gateCalls.filter((messageId) => messageId === 'm1'),
    ).toHaveLength(1);
  });

  it('reports each message only in a batch that has its outcome', async () => {
    const harness = harnessWithDelays(() => -1);
    const reportedBatches: { messageIds: string[]; outcomeKeys: string[] }[] =
      [];
    const execution = harness.useCase.execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message('m1'), message('m2'), message('m3'), message('m4')],
      reserveNewTask: () => true,
      onBatchOutcomes: async (batch) => {
        reportedBatches.push({
          messageIds: batch.messages.map(({ messageId }) => messageId),
          outcomeKeys: batch.outcomes.map(({ messageKey }) => messageKey),
        });
      },
    });

    await flushPromises();
    await jest.advanceTimersByTimeAsync(
      INBOUND_SLOW_CANDIDATE_LOOKUP_MILLISECONDS,
    );
    await flushPromises();
    expect(reportedBatches).toEqual([
      {
        messageIds: ['m2', 'm3'],
        outcomeKeys: ['gmail:m2', 'gmail:m3'],
      },
      {
        messageIds: ['m4'],
        outcomeKeys: ['gmail:m2', 'gmail:m3', 'gmail:m4'],
      },
    ]);

    harness.releaseSlowLookup();
    await execution;

    expect(reportedBatches).toEqual([
      {
        messageIds: ['m2', 'm3'],
        outcomeKeys: ['gmail:m2', 'gmail:m3'],
      },
      {
        messageIds: ['m4'],
        outcomeKeys: ['gmail:m2', 'gmail:m3', 'gmail:m4'],
      },
      { messageIds: ['m1'], outcomeKeys: ['gmail:m1'] },
    ]);
    expect(reportedBatches.flatMap(({ messageIds }) => messageIds)).toEqual([
      'm2',
      'm3',
      'm4',
      'm1',
    ]);
  });

  it('searches each message exactly once when an earlier lookup is slow', async () => {
    const harness = harnessWithDelays(() => -1);
    const execution = harness.useCase.execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: [message('m1'), message('m2'), message('m3')],
      reserveNewTask: () => true,
    });

    await flushPromises();
    await jest.advanceTimersByTimeAsync(
      INBOUND_SLOW_CANDIDATE_LOOKUP_MILLISECONDS,
    );
    await flushPromises();
    expect(harness.searchCalls).toEqual(['m1', 'm2', 'm3']);

    harness.releaseSlowLookup();
    await execution;

    expect(harness.searchCalls).toEqual(['m1', 'm2', 'm3']);
  });
});
