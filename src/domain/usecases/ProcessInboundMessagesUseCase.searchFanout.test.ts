import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { InboundSearchRateLimitError } from '../services/inboundMessage/inboundSearchRateLimit';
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

type Fakes = {
  recordingSearch: jest.Mock;
  search: jest.Mock;
  anySearch: jest.Mock;
  triage: jest.MockedFunction<InboundTriageRepository['runTriage']>;
  processed: Set<string>;
  markProcessed: jest.Mock;
};
const fakesWith = (overrides: Partial<Fakes> = {}): Fakes => ({
  recordingSearch: jest.fn(async () => []),
  search: jest.fn(async () => []),
  anySearch: jest.fn(async () => []),
  triage: jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => ({
    rawText: '{"judgements":[]}',
    inputTokens: 1,
    outputTokens: 1,
  })),
  processed: new Set<string>(),
  markProcessed: jest.fn(async () => undefined),
  ...overrides,
});
const useCaseWith = (fakes: Fakes) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksMentioningAny: fakes.anySearch,
    searchOpenTasksRecordingConversation: fakes.recordingSearch,
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    taskRecordsConversation: async () => true,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => task(99)),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => fakes.processed.has(key),
    markProcessed: fakes.markProcessed,
  };
  const triageRepository: InboundTriageRepository = { runTriage: fakes.triage };
  return new ProcessInboundMessagesUseCase({
    taskRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    triageRepository,
  });
};
const execute = (fakes: Fakes, messages: InboundMessage[]) =>
  useCaseWith(fakes).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages,
    reserveNewTask: () => true,
  });

const executeWithCallbacks = (
  fakes: Fakes,
  messages: InboundMessage[],
  callbacks: Pick<
    Parameters<ProcessInboundMessagesUseCase['execute']>[0],
    | 'onLockAcquired'
    | 'onCandidateSearchStarted'
    | 'onCandidateSearchEnded'
    | 'onTriageStarted'
  >,
) =>
  useCaseWith(fakes).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages,
    reserveNewTask: () => true,
    ...callbacks,
  });

describe('ProcessInboundMessagesUseCase search fan-out', () => {
  it('calls lifecycle callbacks in stage order for a processed message', async () => {
    const fakes = fakesWith({
      triage: jest.fn<
        ReturnType<InboundTriageRepository['runTriage']>,
        Parameters<InboundTriageRepository['runTriage']>
      >(async () => ({
        rawText: '{"judgements":[{"messageId":"m1","category":"ignore"}]}',
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const events: string[] = [];

    await executeWithCallbacks(fakes, [message('m1')], {
      onLockAcquired: (messageKeys) =>
        events.push(`lock:${messageKeys.join(',')}`),
      onCandidateSearchStarted: (messageKey) =>
        events.push(`search-started:${messageKey}`),
      onCandidateSearchEnded: (messageKey) =>
        events.push(`search-ended:${messageKey}`),
      onTriageStarted: (messageKeys) =>
        events.push(`triage:${messageKeys.join(',')}`),
    });

    expect(events).toEqual([
      'lock:gmail:m1',
      'search-started:gmail:m1',
      'search-ended:gmail:m1',
      'triage:gmail:m1',
    ]);
  });

  it('calls the search end callback when candidate search fails', async () => {
    const searchError = new Error('search failed');
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => {
        throw searchError;
      }),
    });
    const events: string[] = [];

    await executeWithCallbacks(fakes, [message('m1')], {
      onCandidateSearchStarted: (messageKey) =>
        events.push(`search-started:${messageKey}`),
      onCandidateSearchEnded: (messageKey) =>
        events.push(`search-ended:${messageKey}`),
    });

    expect(events).toEqual([
      'search-started:gmail:m1',
      'search-ended:gmail:m1',
    ]);
  });

  it('searches all three platform identifiers in one OR search', async () => {
    const fakes = fakesWith();
    await execute(fakes, [
      message('m1', {
        body: 'ID: 123456 and order: 234567 and booking: 345678',
      }),
    ]);

    expect(fakes.anySearch).toHaveBeenCalledTimes(1);
    expect(fakes.anySearch).toHaveBeenCalledWith(
      project,
      ['123456', '234567', '345678'],
      { includeComments: true, includeInboundWrittenComments: true },
    );
    expect(
      fakes.search.mock.calls.filter((call: unknown[]) =>
        ['123456', '234567', '345678'].includes(String(call[1])),
      ),
    ).toEqual([]);
  });

  it('does not issue later search groups after earlier candidates fill the cap', async () => {
    const earlierCandidates = Array.from({ length: 10 }, (_, index) => ({
      ...task(index + 1),
      title: `[CASE-1] Task ${index + 1}`,
    }));
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => earlierCandidates),
      triage: jest.fn<
        ReturnType<InboundTriageRepository['runTriage']>,
        Parameters<InboundTriageRepository['runTriage']>
      >(async () => ({
        rawText: '{"judgements":[{"messageId":"m1","category":"ignore"}]}',
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const result = await execute(fakes, [
      message('m1', {
        subject: '[CASE-1] subject',
        body: 'ID: 123456, 09012345678',
      }),
    ]);

    expect(fakes.search).not.toHaveBeenCalled();
    expect(fakes.anySearch).not.toHaveBeenCalled();
    expect(result.triageUsages).toEqual([{ inputTokens: 1, outputTokens: 1 }]);
    const triageCall = fakes.triage.mock.calls[0];
    if (triageCall === undefined) throw new Error('triage was not called');
    for (const candidate of earlierCandidates)
      expect(triageCall[0].prompt).toContain(
        `${candidate.issueUrl} ${candidate.title}`,
      );
  });

  it('stops candidate searches after the first rate limit in one execute call', async () => {
    const error = new InboundSearchRateLimitError(
      'search quota exhausted',
      1790000000,
    );
    const recordingSearch = jest.fn(async () => {
      throw error;
    });
    const fakes = fakesWith({ recordingSearch });

    const result = await execute(fakes, [
      message('m1'),
      message('m2'),
      message('m3'),
    ]);

    expect(recordingSearch).toHaveBeenCalledTimes(1);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'searchRateLimited',
        reason: error.message,
        resetAtEpochSeconds: error.resetAtEpochSeconds,
      },
      {
        messageKey: 'gmail:m2',
        outcome: 'searchRateLimited',
        reason: error.message,
        resetAtEpochSeconds: error.resetAtEpochSeconds,
      },
      {
        messageKey: 'gmail:m3',
        outcome: 'searchRateLimited',
        reason: error.message,
        resetAtEpochSeconds: error.resetAtEpochSeconds,
      },
    ]);
  });
});
