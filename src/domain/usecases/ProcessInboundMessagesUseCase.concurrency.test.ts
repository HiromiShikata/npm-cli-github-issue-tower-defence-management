import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import { withDistinctiveNameExtraction } from './inboundTriageTestHelper';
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
  conversationId = `thread-${messageId}`,
): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId,
  senderAddress: `${messageId}@example.com`,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: `subject ${messageId}`,
  body: `body ${messageId}`,
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
});

const task = (issueNumber: number, body?: string): CandidateTask => ({
  issueUrl: `https://github.com/example/tasks/issues/${issueNumber}`,
  title: `Task ${issueNumber}`,
  ...(body === undefined ? {} : { body }),
});

type Fakes = {
  triage: jest.Mock;
  recordingSearch: jest.Mock;
  mentionSearch: jest.Mock;
  comment: jest.Mock;
  createTask: jest.Mock;
  processed: InboundProcessedStateRepository;
  useCase: ProcessInboundMessagesUseCase;
};

const fakesWith = (overrides: Partial<Fakes> = {}): Fakes => {
  const triage = jest.fn(async () => ({
    rawText: JSON.stringify({ judgements: [] }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const recordingSearch = jest.fn(
    async (
      _repository: { taskRepository: string; projectUrl: string },
      _conversationId: string,
    ): Promise<CandidateTask[]> => [],
  );
  const mentionSearch = jest.fn(
    async (
      _repository: { taskRepository: string; projectUrl: string },
      _searchText: string,
    ): Promise<CandidateTask[]> => [],
  );
  const comment = jest.fn(async () => undefined);
  const createTask = jest.fn(async () => task(99));
  const processedKeys = new Set<string>();
  const processed: InboundProcessedStateRepository = {
    isProcessed: async (key) => processedKeys.has(key),
    markProcessed: async (keys) =>
      keys.forEach((key) => processedKeys.add(key)),
  };
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: mentionSearch,
    searchOpenTasksRecordingConversation: recordingSearch,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: comment,
    createTask,
  };
  const triageRepository: InboundTriageRepository = {
    runTriage: withDistinctiveNameExtraction(triage),
  };
  const useCase = new ProcessInboundMessagesUseCase({
    triageRepository,
    taskRepository,
    processedStateRepository: processed,
    threadIdOfRfcMessageId: async () => null,
  });
  return {
    triage,
    recordingSearch,
    mentionSearch,
    comment,
    createTask,
    processed,
    useCase,
    ...overrides,
  };
};

const execute = (fakes: Fakes, messages: InboundMessage[]) =>
  fakes.useCase.execute({
    project,
    triageModel: 'model',
    criteriaText: 'criteria',
    messages,
    reserveNewTask: () => true,
  });

describe('ProcessInboundMessagesUseCase concurrency', () => {
  it('runs candidate lookups concurrently but never has more than eight in flight', async () => {
    const fakes = fakesWith();
    let inFlight = 0;
    let maximumInFlight = 0;
    let released = false;
    const pending: Array<() => void> = [];
    fakes.recordingSearch.mockImplementation(() => {
      if (released) return Promise.resolve([]);
      return new Promise<CandidateTask[]>((resolve) => {
        inFlight += 1;
        maximumInFlight = Math.max(maximumInFlight, inFlight);
        pending.push(() => {
          inFlight -= 1;
          resolve([]);
        });
      });
    });
    const execution = execute(
      fakes,
      Array.from({ length: 10 }, (_, index) => message(`m${index + 1}`)),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    try {
      expect(fakes.recordingSearch.mock.calls.length).toBeGreaterThan(1);
      expect(maximumInFlight).toBeGreaterThan(1);
      expect(maximumInFlight).toBeLessThanOrEqual(8);
    } finally {
      released = true;
      pending.forEach((resolve) => resolve());
    }
    void execution.catch(() => undefined);
  });

  it('keeps GitHub writes for one thread in delivery order', async () => {
    const fakes = fakesWith();
    let releaseFirstTriage: (() => void) | undefined;
    const firstTriageBlocked = new Promise<void>((resolve) => {
      releaseFirstTriage = resolve;
    });
    let secondTriageStarted: (() => void) | undefined;
    const secondTriageHasStarted = new Promise<void>((resolve) => {
      secondTriageStarted = resolve;
    });
    let triageCalls = 0;
    fakes.triage.mockImplementation(async ({ prompt }: { prompt: string }) => {
      triageCalls += 1;
      const messageIds = [...prompt.matchAll(/body (m\d+)/g)].map(
        ([, messageId]) => messageId,
      );
      if (triageCalls === 1) await firstTriageBlocked;
      if (triageCalls === 2) secondTriageStarted?.();
      return {
        rawText: JSON.stringify({
          judgements: messageIds.map((messageId) => ({
            messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          })),
        }),
        inputTokens: 1,
        outputTokens: 1,
      };
    });
    const githubWrites: string[] = [];
    const execution = fakes.useCase.execute({
      project,
      triageModel: 'model',
      criteriaText: 'criteria',
      messages: Array.from({ length: 6 }, (_, index) =>
        message(`m${index + 1}`, 'same-thread'),
      ),
      reserveNewTask: () => true,
      onGithubWritten: (messageKey) => githubWrites.push(messageKey),
    });
    try {
      await Promise.race([
        secondTriageHasStarted,
        new Promise<void>((resolve) => setTimeout(resolve, 1000)),
      ]);
      expect(triageCalls).toBe(2);
    } finally {
      releaseFirstTriage?.();
    }
    await execution;
    expect(githubWrites).toEqual(
      Array.from({ length: 6 }, (_, index) => `gmail:m${index + 1}`),
    );
  });

  it('maps concurrent triage chunks back to their messages in delivery order', async () => {
    const fakes = fakesWith();
    const triagePending: Array<() => void> = [];
    let triageReleased = false;
    fakes.triage.mockImplementation(async ({ prompt }: { prompt: string }) => {
      const messageId = /body (m\d+)/.exec(prompt)?.[1] ?? 'm1';
      if (!triageReleased)
        await new Promise<void>((resolve) => triagePending.push(resolve));
      return {
        rawText: JSON.stringify({
          judgements: [{ messageId, category: 'ignore' }],
        }),
        inputTokens: 1,
        outputTokens: 1,
      };
    });
    const execution = execute(
      fakes,
      Array.from({ length: 6 }, (_, index) => message(`m${index + 1}`)),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    try {
      expect(fakes.triage).toHaveBeenCalledTimes(2);
    } finally {
      triageReleased = true;
      triagePending.forEach((resolve) => resolve());
    }
    const result = await execution;
    expect(result.outcomes.map(({ messageKey }) => messageKey)).toEqual(
      Array.from({ length: 6 }, (_, index) => `gmail:m${index + 1}`),
    );
  });

  it('propagates one candidate lookup failure while processing independent messages', async () => {
    const fakes = fakesWith();
    fakes.recordingSearch.mockImplementation(
      async (
        _repository: { taskRepository: string; projectUrl: string },
        conversationId: string,
      ) => {
        if (conversationId === 'thread-m1') throw new Error('lookup failed');
        return [];
      },
    );
    const result = await execute(fakes, [message('m1'), message('m2')]);
    expect(result.outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageKey: 'gmail:m1', outcome: 'failed' }),
        expect.objectContaining({ messageKey: 'gmail:m2' }),
      ]),
    );
    expect(result.outcomes).toHaveLength(2);
  });

  it('processes a duplicated delivery exactly once', async () => {
    const fakes = fakesWith();
    const duplicated = message('m1');
    const result = await execute(fakes, [duplicated, duplicated]);
    expect(fakes.triage).toHaveBeenCalledTimes(1);
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]).toEqual(
      expect.objectContaining({ messageKey: 'gmail:m1' }),
    );
  });

  it('settles later triage batches when an earlier batch triage call throws', async () => {
    const fakes = fakesWith();
    let triageCalls = 0;
    fakes.triage.mockImplementation(async ({ prompt }: { prompt: string }) => {
      triageCalls += 1;
      if (triageCalls === 1) throw new Error('triage failed');
      const messageIds = [...prompt.matchAll(/body (m\d+)/g)].map(
        ([, messageId]) => messageId,
      );
      return {
        rawText: JSON.stringify({
          judgements: messageIds.map((messageId) => ({
            messageId,
            category: 'ignore',
          })),
        }),
        inputTokens: 1,
        outputTokens: 1,
      };
    });
    const result = await Promise.race([
      execute(
        fakes,
        Array.from({ length: 5 }, (_, index) => message(`m${index + 1}`)),
      ),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('execute did not settle')), 5000),
      ),
    ]);
    expect(result.outcomes.map(({ messageKey }) => messageKey)).toEqual(
      Array.from({ length: 5 }, (_, index) => `gmail:m${index + 1}`),
    );
  });
});
