import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { OwnerCalendarRepository } from './adapter-interfaces/OwnerCalendarRepository';
import { inboundDigestIssueBody } from '../services/inboundMessage/inboundDigestIssue';
import { InboundSearchRateLimitError } from '../services/inboundMessage/inboundSearchRateLimit';
import {
  inboundNewTaskTitleOf,
  inboundTaskCommentBodyOf,
} from '../services/inboundMessage/inboundTaskComment';
import {
  ProcessInboundMessagesUseCase,
  type InboundMessageOutcome,
} from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: ['Label_2'],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

type TestInboundMessageOverrides = Partial<InboundMessage> & {
  senderHeaderAddress?: string;
};

const message = (
  messageId: string,
  overrides: TestInboundMessageOverrides = {},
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

const taskA: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/1',
  title: 'A',
};
const taskB: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/2',
  title: 'B',
};

type Fakes = {
  triage: jest.Mock;
  search: jest.Mock;
  recordingSearch: jest.Mock;
  sentMessageSearch: jest.Mock;
  sentMessagesOfThread: jest.Mock;
  comment: jest.Mock;
  createTask: jest.Mock;
  findTaskByExactTitleUpdatedSince: jest.Mock;
  processed: Set<string>;
  markProcessed: jest.Mock;
  ownerCalendarRepository?: jest.Mock;
  taskHasComment?: jest.Mock;
};

const fakesWith = (overrides: Partial<Fakes> = {}): Fakes => {
  const processed = new Set<string>();
  return {
    triage: jest.fn(async () => ({
      rawText: '{"judgements":[]}',
      inputTokens: 10,
      outputTokens: 2,
    })),
    search: jest.fn(async () => []),
    recordingSearch: jest.fn(async () => []),
    sentMessageSearch: jest.fn(async () => []),
    sentMessagesOfThread: jest.fn(async () => []),
    comment: jest.fn(async () => undefined),
    createTask: jest.fn(async () => ({
      issueUrl: 'https://github.com/o/r/issues/9',
      title: 'new',
    })),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    processed,
    markProcessed: jest.fn(async (keys: string[]) => {
      keys.forEach((key) => processed.add(key));
    }),
    ...overrides,
  };
};

const useCaseWith = (fakes: Fakes, clock?: () => Date) => {
  const triageRepository: InboundTriageRepository = { runTriage: fakes.triage };
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksRecordingConversation: fakes.recordingSearch,
    searchOpenTasksMentioningSentMessages: fakes.sentMessageSearch,
    taskRecordsConversation: async () => true,
    findTaskByExactTitleUpdatedSince: fakes.findTaskByExactTitleUpdatedSince,
    commentOnTask: fakes.comment,
    createTask: fakes.createTask,
    ...(fakes.taskHasComment === undefined
      ? {}
      : { taskHasComment: fakes.taskHasComment }),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => fakes.processed.has(key),
    markProcessed: fakes.markProcessed,
  };
  return new ProcessInboundMessagesUseCase({
    triageRepository,
    taskRepository,
    processedStateRepository,
    sentMessagesOfThread: fakes.sentMessagesOfThread,
    ...(fakes.ownerCalendarRepository === undefined
      ? {}
      : {
          ownerCalendarRepository: {
            listEventsBetween: fakes.ownerCalendarRepository,
          } satisfies OwnerCalendarRepository,
        }),
    ...(clock === undefined ? {} : { clock }),
  });
};

const run = (
  fakes: Fakes,
  messages: InboundMessage[],
  projectOverride: InboundIngestProjectConfig = project,
) =>
  useCaseWith(fakes).execute({
    project: projectOverride,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages,
    reserveNewTask: () => true,
  });

const runWithProject = (
  fakes: Fakes,
  messages: InboundMessage[],
  projectOverride: InboundIngestProjectConfig,
) =>
  useCaseWith(fakes).execute({
    project: projectOverride,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages,
    reserveNewTask: () => true,
  });

const executeWithClock = (
  fakes: Fakes,
  clock: () => Date,
  messages: InboundMessage[],
) =>
  useCaseWith(fakes, clock).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages,
    reserveNewTask: () => true,
  });

const triagePromptAt = (triage: jest.Mock, callIndex: number): string => {
  const call: unknown = triage.mock.calls[callIndex];
  if (!Array.isArray(call)) {
    throw new Error(`Missing triage call at index ${callIndex}`);
  }
  const input: unknown = call[0];
  if (
    typeof input !== 'object' ||
    input === null ||
    !('prompt' in input) ||
    typeof input.prompt !== 'string'
  ) {
    throw new Error(`Missing triage prompt at index ${callIndex}`);
  }
  return input.prompt;
};

describe('ProcessInboundMessagesUseCase', () => {
  it('searches the conversation, the sender address and the extra term, and merges the matches under the cap', async () => {
    const taskC: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/3',
      title: 'C',
    };
    const taskD: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/4',
      title: 'D',
    };
    const searchedTerms: string[] = [];
    const recordingSearch = jest.fn(async () => [taskA, taskC]);
    const fakes = fakesWith({
      recordingSearch,
      search: jest.fn(async (_repo: string, text: string) => {
        searchedTerms.push(text);
        const results: Record<string, CandidateTask[]> = {
          'sender@example.com': [taskB, taskA],
          'Taro Sample': [taskD],
        };
        return results[text] ?? [];
      }),
    });
    await run(fakes, [
      message('m1', {
        channel: 'chat',
        conversationId: 'spaces/space-1/threads/thread-m1',
        senderDisplayName: 'Taro Sample',
      }),
    ]);
    expect(recordingSearch).toHaveBeenCalledWith(
      project.taskRepository,
      'spaces/space-1/threads/thread-m1',
    );
    expect(searchedTerms).toEqual(['sender@example.com', 'Taro Sample']);
    const candidateUrls = triagePromptAt(fakes.triage, 0)
      .split('\n')
      .filter((line) => line.startsWith('  - https://'))
      .map((line) => line.trim().split(' ')[1]);
    expect(candidateUrls).toEqual([
      taskA.issueUrl,
      taskC.issueUrl,
      taskB.issueUrl,
      taskD.issueUrl,
    ]);
  });

  it('lists the tasks that hold a sent record of the thread before the sender matches', async () => {
    const sentRecordTask: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/21',
      title: 'Sent record',
    };
    const fakes = fakesWith({
      sentMessageSearch: jest.fn(async () => [sentRecordTask]),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      search: jest.fn(async (_repo: string, text: string) =>
        text === 'sender@example.com' ? [taskB] : [],
      ),
    });
    await run(fakes, [message('m1')]);
    const candidateUrls = triagePromptAt(fakes.triage, 0)
      .split('\n')
      .filter((line) => line.startsWith('  - https://'))
      .map((line) => line.trim().split(' ')[1]);
    expect(candidateUrls).toEqual([sentRecordTask.issueUrl, taskB.issueUrl]);
  });

  it('keeps the sender and extra-term candidates within the candidate limit', async () => {
    const senderTasks: CandidateTask[] = Array.from(
      { length: 12 },
      (_, index) => ({
        issueUrl: `https://github.com/o/r/issues/${100 + index}`,
        title: `S${index}`,
      }),
    );
    const fakes = fakesWith({
      search: jest.fn(async (_repo: string, text: string) =>
        text === 'sender@example.com' ? senderTasks : [],
      ),
    });
    await run(fakes, [message('m1')]);
    const candidateLines = triagePromptAt(fakes.triage, 0)
      .split('\n')
      .filter((line) => line.startsWith('  - https://'));
    expect(candidateLines).toHaveLength(10);
  });

  it('records a message without a destination on the daily digest issue', async () => {
    const fakes = fakesWith({
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'record', candidateIssueUrl: null },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const result = await executeWithClock(
      fakes,
      () => new Date('2026-12-13T12:00:00Z'),
      [message('m1')],
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'recordedToDigest',
        issueUrl: 'https://github.com/o/r/issues/9',
      },
    ]);
    expect(fakes.findTaskByExactTitleUpdatedSince).toHaveBeenCalledWith({
      taskRepository: project.taskRepository,
      title: '連絡の記録（宛先なし） 2026-12-13',
      updatedSinceIso: '2026-12-13T00:00:00Z',
    });
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(inboundDigestIssueBody).not.toContain('Conversation id:');
    expect(fakes.createTask).toHaveBeenCalledWith({
      taskRepository: project.taskRepository,
      title: '連絡の記録（宛先なし） 2026-12-13',
      body: inboundDigestIssueBody,
      labelNames: project.newTaskLabelNames,
    });
    expect(fakes.comment).toHaveBeenCalledWith(
      'https://github.com/o/r/issues/9',
      inboundTaskCommentBodyOf(message('m1')),
    );
    expect(fakes.createTask).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: inboundNewTaskTitleOf(message('m1')) }),
    );
    expect([...fakes.processed]).toEqual(['gmail:m1']);
  });

  it('retries only the sent-record comment that failed', async () => {
    const sentRecordTasks = [
      taskB,
      { issueUrl: 'https://github.com/o/r/issues/3', title: 'C' },
      { issueUrl: 'https://github.com/o/r/issues/4', title: 'D' },
    ];
    let shouldFail = true;
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      sentMessageSearch: jest.fn(async () => sentRecordTasks),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
      comment: jest.fn(async (issueUrl: string) => {
        if (issueUrl === taskB.issueUrl && shouldFail) {
          throw new Error('sent comment failed');
        }
      }),
    });

    const firstResult = await run(fakes, [message('m1')]);

    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.any(String),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      taskB.issueUrl,
      expect.any(String),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      sentRecordTasks[1].issueUrl,
      expect.any(String),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      sentRecordTasks[2].issueUrl,
      expect.any(String),
    );
    expect(firstResult.outcomes).toEqual(
      expect.arrayContaining([
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: taskA.issueUrl,
          createdTask: false,
        },
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: sentRecordTasks[1].issueUrl,
          createdTask: false,
        },
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: sentRecordTasks[2].issueUrl,
          createdTask: false,
        },
        {
          messageKey: 'gmail:m1',
          outcome: 'failed',
          reason: 'sent comment failed',
        },
      ]),
    );
    expect([...fakes.processed]).not.toContain('gmail:m1');

    shouldFail = false;
    const commentCountBeforeRetry = fakes.comment.mock.calls.length;
    const triageCallCountBeforeRetry = fakes.triage.mock.calls.length;
    const secondResult = await run(fakes, [message('m1')]);

    expect(fakes.comment.mock.calls.slice(commentCountBeforeRetry)).toEqual([
      [taskB.issueUrl, expect.any(String)],
    ]);
    expect(fakes.triage).toHaveBeenCalledTimes(triageCallCountBeforeRetry);
    expect(secondResult.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'threadMatchedWoken',
        issueUrl: taskB.issueUrl,
        createdTask: false,
      },
    ]);
    expect([...fakes.processed]).toContain('gmail:m1');
  });

  it('retries sent-record comments after restarting the use case', async () => {
    let shouldFail = true;
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      sentMessageSearch: jest.fn(async () => [taskB]),
      sentMessagesOfThread: jest.fn(async () => [
        {
          sentMessageId: 'a1b2c3d4e5f60001',
          sentAtIso: '2026-12-13T00:00:00Z',
        },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
      comment: jest.fn(async (issueUrl: string) => {
        if (issueUrl === taskB.issueUrl && shouldFail)
          throw new Error('sent comment failed');
      }),
    });

    const firstResult = await run(fakes, [message('m1')]);
    expect(firstResult.outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: taskA.issueUrl,
        }),
        {
          messageKey: 'gmail:m1',
          outcome: 'failed',
          reason: 'sent comment failed',
        },
      ]),
    );
    expect([...fakes.processed]).not.toContain('gmail:m1');

    shouldFail = false;
    const commentCountBeforeRetry = fakes.comment.mock.calls.length;
    const secondResult = await useCaseWith(fakes).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message('m1')],
      reserveNewTask: () => true,
    });

    expect(fakes.triage).toHaveBeenCalledTimes(1);
    expect(fakes.comment.mock.calls.slice(commentCountBeforeRetry)).toEqual([
      [taskB.issueUrl, expect.any(String)],
    ]);
    expect(secondResult.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'threadMatchedWoken',
        issueUrl: taskB.issueUrl,
        createdTask: false,
      },
    ]);
    expect([...fakes.processed]).toContain('gmail:m1');
  });

  it('retries each failed sent-record comment until all owners succeed', async () => {
    const sentRecordTasks = [
      taskB,
      { issueUrl: 'https://github.com/o/r/issues/3', title: 'C' },
      { issueUrl: 'https://github.com/o/r/issues/4', title: 'D' },
    ];
    let runNumber = 1;
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      sentMessageSearch: jest.fn(async () => sentRecordTasks),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
      comment: jest.fn(async (issueUrl: string) => {
        if (runNumber === 1 && issueUrl === taskB.issueUrl)
          throw new Error('sent comment failed');
      }),
    });

    await run(fakes, [message('m1')]);
    runNumber = 2;
    const commentCountBeforeSecondRun = fakes.comment.mock.calls.length;
    await useCaseWith(fakes).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message('m1')],
      reserveNewTask: () => true,
    });
    runNumber = 3;
    const commentCountBeforeThirdRun = fakes.comment.mock.calls.length;
    await useCaseWith(fakes).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message('m1')],
      reserveNewTask: () => true,
    });

    expect(
      fakes.comment.mock.calls
        .slice(commentCountBeforeSecondRun, commentCountBeforeThirdRun)
        .map((call: unknown[]) => String(call[0])),
    ).toEqual([sentRecordTasks[0].issueUrl]);
    expect(
      fakes.comment.mock.calls
        .slice(commentCountBeforeThirdRun)
        .map((call: unknown[]) => String(call[0])),
    ).toEqual([]);
    expect(
      fakes.comment.mock.calls.reduce<Record<string, number>>(
        (counts, call: unknown[]) => {
          const issueUrl = String(call[0]);
          counts[issueUrl] = (counts[issueUrl] ?? 0) + 1;
          return counts;
        },
        {},
      ),
    ).toEqual({
      [taskA.issueUrl]: 1,
      [taskB.issueUrl]: 2,
      [sentRecordTasks[1].issueUrl]: 1,
      [sentRecordTasks[2].issueUrl]: 1,
    });
    expect([...fakes.processed]).toContain('gmail:m1');
  });

  it('does not look up Gmail sent ids for a Slack message with a conversation', async () => {
    const sentMessagesOfThread = jest.fn(async () => {
      throw new Error('gmail thread lookup failed');
    });
    const fakes = fakesWith({
      sentMessagesOfThread,
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [{ messageId: 'm1', category: 'ignore' }],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await run(fakes, [
      message('m1', { channel: 'slack', conversationId: 'slack-thread-1' }),
    ]);

    expect(sentMessagesOfThread).not.toHaveBeenCalled();
    expect(fakes.triage).toHaveBeenCalled();
    expect(result.outcomes).not.toContainEqual(
      expect.objectContaining({ messageKey: 'slack:m1', outcome: 'failed' }),
    );
  });

  it('stops sent-record comments at a rate limit and retries all of them', async () => {
    const sentRecordTasks = [
      taskB,
      { issueUrl: 'https://github.com/o/r/issues/3', title: 'C' },
      { issueUrl: 'https://github.com/o/r/issues/4', title: 'D' },
    ];
    let shouldRateLimit = true;
    const wrapperRefusal =
      'sent comment rate limited until 2026-12-17T02:30:21Z';
    const resetAtEpochSeconds = Date.parse('2026-12-17T02:30:21Z') / 1000;
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      sentMessageSearch: jest.fn(async () => sentRecordTasks),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
      comment: jest.fn(async (issueUrl: string) => {
        if (issueUrl === taskB.issueUrl && shouldRateLimit) {
          throw new InboundSearchRateLimitError(
            wrapperRefusal,
            resetAtEpochSeconds,
          );
        }
      }),
    });

    const firstResult = await run(fakes, [message('m1')]);

    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.any(String),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      taskB.issueUrl,
      expect.any(String),
    );
    expect(fakes.comment).not.toHaveBeenCalledWith(
      sentRecordTasks[1].issueUrl,
      expect.any(String),
    );
    expect(fakes.comment).not.toHaveBeenCalledWith(
      sentRecordTasks[2].issueUrl,
      expect.any(String),
    );
    expect(firstResult.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
        createdTask: false,
      },
      {
        messageKey: 'gmail:m1',
        outcome: 'searchRateLimited',
        reason: wrapperRefusal,
        resetAtEpochSeconds,
      },
    ]);
    expect([...fakes.processed]).not.toContain('gmail:m1');

    shouldRateLimit = false;
    const commentCountBeforeRetry = fakes.comment.mock.calls.length;
    await run(fakes, [message('m1')]);

    expect(
      fakes.comment.mock.calls
        .slice(commentCountBeforeRetry)
        .map((call: unknown[]) => String(call[0])),
    ).toEqual(sentRecordTasks.map(({ issueUrl }) => issueUrl));
    expect([...fakes.processed]).toContain('gmail:m1');
  });

  it('keeps the body outcome when a sent-record comment hits a rate limit', async () => {
    const wrapperRefusal =
      'sent comment rate limited until 2026-12-18T00:00:00Z';
    const resetAtEpochSeconds = Date.parse('2026-12-18T00:00:00Z') / 1000;
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      sentMessageSearch: jest.fn(async () => [taskB]),
      sentMessagesOfThread: jest.fn(async () => [
        {
          sentMessageId: 'a1b2c3d4e5f60001',
          sentAtIso: '2026-12-13T00:00:00Z',
        },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
      comment: jest.fn(async (issueUrl: string) => {
        if (issueUrl === taskB.issueUrl)
          throw new InboundSearchRateLimitError(
            wrapperRefusal,
            resetAtEpochSeconds,
          );
      }),
    });

    const result = await run(fakes, [message('m1')]);

    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
        createdTask: false,
      },
      {
        messageKey: 'gmail:m1',
        outcome: 'searchRateLimited',
        reason: wrapperRefusal,
        resetAtEpochSeconds,
      },
    ]);
    expect([...fakes.processed]).not.toContain('gmail:m1');
  });

  it('keeps the body outcome and retries remaining sent-record owners after a rate limit', async () => {
    const sentRecordTasks = [
      taskB,
      { issueUrl: 'https://github.com/o/r/issues/3', title: 'C' },
    ];
    const wrapperRefusal =
      'sent comment rate limited until 2026-12-18T00:00:00Z';
    const resetAtEpochSeconds = Date.parse('2026-12-18T00:00:00Z') / 1000;
    let shouldRateLimit = true;
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      sentMessageSearch: jest.fn(async () => sentRecordTasks),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
      comment: jest.fn(async (issueUrl: string) => {
        if (issueUrl === taskB.issueUrl && shouldRateLimit)
          throw new InboundSearchRateLimitError(
            wrapperRefusal,
            resetAtEpochSeconds,
          );
      }),
    });

    const firstResult = await run(fakes, [message('m1')]);

    expect(firstResult.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
        createdTask: false,
      },
      {
        messageKey: 'gmail:m1',
        outcome: 'searchRateLimited',
        reason: wrapperRefusal,
        resetAtEpochSeconds,
      },
    ]);
    expect(fakes.comment).not.toHaveBeenCalledWith(
      sentRecordTasks[1].issueUrl,
      expect.any(String),
    );
    expect([...fakes.processed]).not.toContain('gmail:m1');

    shouldRateLimit = false;
    const commentCountBeforeRetry = fakes.comment.mock.calls.length;
    await useCaseWith(fakes).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message('m1')],
      reserveNewTask: () => true,
    });

    expect(fakes.comment.mock.calls.slice(commentCountBeforeRetry)).toEqual([
      [taskB.issueUrl, expect.any(String)],
      [sentRecordTasks[1].issueUrl, expect.any(String)],
    ]);
    expect(fakes.comment).toHaveBeenCalledTimes(4);
    expect([...fakes.processed]).toContain('gmail:m1');
  });

  it('comments the body-line owner and every sent-record owner returned by search', async () => {
    const taskC: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/3',
      title: 'C',
    };
    const quotingTask: CandidateTask = {
      issueUrl: 'https://github.com/example/tasks/issues/9',
      title: 'Q',
    };
    const sentIds = [
      { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      { sentMessageId: 'S2', sentAtIso: '2026-12-13T00:10:00Z' },
    ];
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      sentMessageSearch: jest.fn(async () => [taskB, taskC]),
      sentMessagesOfThread: jest.fn(async () => sentIds),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await run(fakes, [message('m1')]);

    expect(fakes.sentMessageSearch).toHaveBeenCalledWith(
      project.taskRepository,
      sentIds,
    );
    expect(
      fakes.comment.mock.calls.map((call: unknown[]) => String(call[0])),
    ).toEqual([taskA.issueUrl, taskB.issueUrl, taskC.issueUrl]);
    expect(fakes.comment).not.toHaveBeenCalledWith(
      quotingTask.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: taskB.issueUrl,
        }),
        expect.objectContaining({
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: taskC.issueUrl,
        }),
      ]),
    );
  });

  it('uses one digest for two messages of the same matter in one batch', async () => {
    const fakes = fakesWith({
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'record', candidateIssueUrl: null },
            { messageId: 'm2', category: 'record', candidateIssueUrl: null },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const messages = [
      message('m1', {
        conversationId: 'same-conversation',
        senderAddress: 'same@example.com',
      }),
      message('m2', {
        conversationId: 'same-conversation',
        senderAddress: 'same@example.com',
      }),
    ];
    const result = await executeWithClock(
      fakes,
      () => new Date('2026-12-13T12:00:00Z'),
      messages,
    );
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.findTaskByExactTitleUpdatedSince).toHaveBeenCalledTimes(1);
    expect(fakes.comment).toHaveBeenCalledTimes(2);
    expect(fakes.comment).toHaveBeenNthCalledWith(
      1,
      'https://github.com/o/r/issues/9',
      inboundTaskCommentBodyOf(messages[0]),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      'https://github.com/o/r/issues/9',
      inboundTaskCommentBodyOf(messages[1]),
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'recordedToDigest',
        issueUrl: 'https://github.com/o/r/issues/9',
      },
      {
        messageKey: 'gmail:m2',
        outcome: 'recordedToDigest',
        issueUrl: 'https://github.com/o/r/issues/9',
      },
    ]);
    expect(result.outcomes.map((o) => o.outcome)).not.toContain(
      'actionOnExistingTask',
    );
    expect(result.outcomes.map((o) => o.outcome)).not.toContain(
      'threadMatchedWoken',
    );
  });

  it('does not group unrelated messages that have an empty conversation id', async () => {
    const fakes = fakesWith({
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'action', candidateIssueUrl: 'new' },
            { messageId: 'm2', category: 'action', candidateIssueUrl: 'new' },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await run(fakes, [
      message('m1', { conversationId: '' }),
      message('m2', { conversationId: '' }),
    ]);

    expect(fakes.createTask).toHaveBeenCalledTimes(2);
    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual([
      'taskCreated',
      'taskCreated',
    ]);
  });

  it('reuses an open digest returned by the exact-title lookup', async () => {
    const digest = {
      issueUrl: 'https://github.com/o/r/issues/20',
      title: '連絡の記録（宛先なし） 2026-12-13',
    };
    const fakes = fakesWith({
      findTaskByExactTitleUpdatedSince: jest.fn(async () => digest),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'record', candidateIssueUrl: null },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const result = await executeWithClock(
      fakes,
      () => new Date('2026-12-13T12:00:00Z'),
      [message('m1')],
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.comment).toHaveBeenCalledWith(
      digest.issueUrl,
      inboundTaskCommentBodyOf(message('m1')),
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'recordedToDigest',
        issueUrl: digest.issueUrl,
      },
    ]);
  });

  const recordTriageReply = (messageId: string) => ({
    rawText: JSON.stringify({
      judgements: [{ messageId, category: 'record', candidateIssueUrl: null }],
    }),
    inputTokens: 1,
    outputTokens: 1,
  });

  it('caches a digest across execute calls for the same UTC date', async () => {
    const fakes = fakesWith({
      triage: jest
        .fn()
        .mockResolvedValueOnce(recordTriageReply('m1'))
        .mockResolvedValueOnce(recordTriageReply('m2')),
    });
    const useCase = useCaseWith(fakes, () => new Date('2026-12-13T12:00:00Z'));
    const input = {
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message('m1')],
      reserveNewTask: () => true,
    };
    await useCase.execute(input);
    await useCase.execute({ ...input, messages: [message('m2')] });
    expect(fakes.findTaskByExactTitleUpdatedSince).toHaveBeenCalledTimes(1);
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.comment).toHaveBeenCalledTimes(2);
  });

  it('starts a new digest lookup when the UTC date changes', async () => {
    let now = new Date('2026-12-13T12:00:00Z');
    const fakes = fakesWith({
      triage: jest
        .fn()
        .mockResolvedValueOnce(recordTriageReply('m1'))
        .mockResolvedValueOnce(recordTriageReply('m2')),
    });
    const useCase = useCaseWith(fakes, () => now);
    const input = {
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message('m1')],
      reserveNewTask: () => true,
    };
    await useCase.execute(input);
    now = new Date('2026-12-14T00:00:00Z');
    await useCase.execute({ ...input, messages: [message('m2')] });
    expect(fakes.findTaskByExactTitleUpdatedSince).toHaveBeenNthCalledWith(2, {
      taskRepository: project.taskRepository,
      title: '連絡の記録（宛先なし） 2026-12-14',
      updatedSinceIso: '2026-12-14T00:00:00Z',
    });
    expect(fakes.createTask).toHaveBeenCalledTimes(2);
  });

  it('reports a digest lookup rate limit without processing the message', async () => {
    const error = new InboundSearchRateLimitError('rate limited', 1765767600);
    const fakes = fakesWith({
      findTaskByExactTitleUpdatedSince: jest.fn(async () => {
        throw error;
      }),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'record', candidateIssueUrl: null },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const result = await executeWithClock(
      fakes,
      () => new Date('2026-12-13T12:00:00Z'),
      [message('m1')],
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'searchRateLimited',
        reason: 'rate limited',
        resetAtEpochSeconds: 1765767600,
      },
    ]);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.markProcessed).not.toHaveBeenCalled();
  });

  it('reports a digest creation failure without waking or processing the message', async () => {
    const fakes = fakesWith({
      createTask: jest.fn(async () => {
        throw new Error('digest creation failed');
      }),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'record', candidateIssueUrl: null },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const result = await executeWithClock(
      fakes,
      () => new Date('2026-12-13T12:00:00Z'),
      [message('m1')],
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'failed',
        reason: 'digest creation failed',
      },
    ]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(fakes.markProcessed).not.toHaveBeenCalled();
  });

  it('does not match a task returned only by the conversation mention search', async () => {
    const fakes = fakesWith({
      search: jest.fn(async (_repo: string, text: string) =>
        text === 'thread-m1' ? [taskA] : [],
      ),
    });
    const result = await run(fakes, [message('m1')]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(String(result.outcomes[0]?.outcome)).not.toMatch(/^threadMatched/);
  });

  it('does not produce a single thread match when recording search returns two tasks', async () => {
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA, taskB]),
    });
    const result = await run(fakes, [message('m1')]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(String(result.outcomes[0]?.outcome)).not.toMatch(/^threadMatched/);
  });

  it.each([
    {
      name: 'record',
      judgement: { category: 'record', candidateIssueUrl: taskA.issueUrl },
      expectedCategory: 'record',
    },
    {
      name: 'ignore',
      judgement: { category: 'ignore' },
      expectedCategory: 'ignore',
    },
  ])(
    'comments a single thread match without a wake when triage answers $name',
    async ({ judgement, expectedCategory }) => {
      const fakes = fakesWith({
        recordingSearch: jest.fn(async (_repo: string, text: string) =>
          text === 'thread-m1' ? [taskA] : [],
        ),
        triage: jest.fn(async () => ({
          rawText: JSON.stringify({
            judgements: [{ messageId: 'm1', ...judgement }],
          }),
          inputTokens: 1,
          outputTokens: 1,
        })),
      });
      const result = await run(fakes, [message('m1')]);
      expect(fakes.comment).toHaveBeenCalledWith(
        taskA.issueUrl,
        expect.stringContaining('Conversation id: thread-m1'),
      );
      expect(result.outcomes).toEqual([
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedNotWoken',
          issueUrl: taskA.issueUrl,
          category: expectedCategory,
        },
      ]);
      expect([...fakes.processed]).toEqual(['gmail:m1']);
    },
  );

  it('records an action on the single thread match without creating a task', async () => {
    const fakes = fakesWith({
      recordingSearch: jest.fn(async (_repo: string, text: string) =>
        text === 'thread-m1' ? [taskA] : [],
      ),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'action', candidateIssueUrl: 'new' },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const result = await run(fakes, [message('m1')]);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.stringContaining('Conversation id: thread-m1'),
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
        createdTask: false,
      },
    ]);
  });

  it('records both the body-line match and the task with a sent record of the thread', async () => {
    const conversationId = 'a1b2c3d4e5f60002';
    const sentRecordTask: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/1001',
      title: 'Sent record task',
    };
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      sentMessageSearch: jest.fn(async () => [sentRecordTask]),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const inboundMessage = message('m1', { conversationId });

    const result = await run(fakes, [inboundMessage]);

    expect(fakes.sentMessageSearch).toHaveBeenCalledWith(
      project.taskRepository,
      [{ sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' }],
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.stringContaining(`Conversation id: ${conversationId}`),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      sentRecordTask.issueUrl,
      expect.stringContaining(`Conversation id: ${conversationId}`),
    );
    expect(fakes.comment).toHaveBeenCalledTimes(2);
    expect(result.outcomes).toHaveLength(2);
    expect(result.outcomes).toEqual(
      expect.arrayContaining([
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: taskA.issueUrl,
          createdTask: false,
        },
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: sentRecordTask.issueUrl,
          createdTask: false,
        },
      ]),
    );
    expect([...fakes.processed]).toEqual(['gmail:m1']);
  });

  it('routes an inbound reply to both in-window sent-record tasks, not a later quote', async () => {
    const recorderA: CandidateTask = {
      issueUrl: 'https://github.com/example/tasks/issues/101',
      title: 'Recorder A',
    };
    const recorderB: CandidateTask = {
      issueUrl: 'https://github.com/example/tasks/issues/102',
      title: 'Recorder B',
    };
    const laterQuote: CandidateTask = {
      issueUrl: 'https://github.com/example/tasks/issues/103',
      title: 'Later quote',
    };
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [recorderA]),
      sentMessageSearch: jest.fn(async () => [recorderA, recorderB]),
      sentMessagesOfThread: jest.fn(async () => [
        {
          sentMessageId: 'a1b2c3d4e5f60001',
          sentAtIso: '2026-12-20T00:00:00Z',
        },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'a1b2c3d4e5f60009',
              category: 'action',
              candidateIssueUrl: recorderA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    await run(fakes, [
      message('a1b2c3d4e5f60009', {
        conversationId: 'a1b2c3d4e5f60010',
        sentAtIso: '2026-12-20T04:00:00Z',
      }),
    ]);

    expect(fakes.sentMessageSearch).toHaveBeenCalledWith(
      project.taskRepository,
      [
        {
          sentMessageId: 'a1b2c3d4e5f60001',
          sentAtIso: '2026-12-20T00:00:00Z',
        },
      ],
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      recorderA.issueUrl,
      expect.any(String),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      recorderB.issueUrl,
      expect.any(String),
    );
    expect(fakes.comment).not.toHaveBeenCalledWith(
      laterQuote.issueUrl,
      expect.any(String),
    );
  });

  it('attempts every sent-record comment after one sent-record comment fails', async () => {
    const sentRecordTasks = [
      { issueUrl: 'https://github.com/o/r/issues/10', title: 'Sent record 1' },
      { issueUrl: 'https://github.com/o/r/issues/11', title: 'Sent record 2' },
      { issueUrl: 'https://github.com/o/r/issues/12', title: 'Sent record 3' },
    ];
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      sentMessageSearch: jest.fn(async () => sentRecordTasks),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
      comment: jest.fn(async (issueUrl: string) => {
        if (issueUrl === sentRecordTasks[1].issueUrl) {
          throw new Error('sent-record comment failed');
        }
      }),
    });

    const result = await run(fakes, [message('m1')]);

    expect(fakes.comment).toHaveBeenCalledWith(
      sentRecordTasks[0].issueUrl,
      expect.any(String),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      sentRecordTasks[2].issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toHaveLength(4);
    expect(result.outcomes).toEqual(
      expect.arrayContaining([
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: taskA.issueUrl,
          createdTask: false,
        },
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: sentRecordTasks[0].issueUrl,
          createdTask: false,
        },
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: sentRecordTasks[2].issueUrl,
          createdTask: false,
        },
        {
          messageKey: 'gmail:m1',
          outcome: 'failed',
          reason: 'sent-record comment failed',
        },
      ]),
    );
    expect([...fakes.processed]).not.toContain('gmail:m1');
  });

  it('does not comment sent-record tasks when reserving a new task is rate limited', async () => {
    const fakes = fakesWith({
      sentMessageSearch: jest.fn(async () => [taskA]),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'action', candidateIssueUrl: 'new' },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await useCaseWith(fakes).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [message('m1')],
      reserveNewTask: () => false,
    });

    expect(fakes.comment).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          messageKey: 'gmail:m1',
          outcome: 'rateLimited',
        }),
      ]),
    );
    expect([...fakes.processed]).toEqual([]);
  });

  it('comments a sent-record task only once when it is also the existing task', async () => {
    const fakes = fakesWith({
      search: jest.fn(async (_repo: string, text: string) =>
        text === 'sender@example.com' ? [taskA] : [],
      ),
      sentMessageSearch: jest.fn(async () => [taskA]),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    await run(fakes, [message('m1')]);

    expect(fakes.comment).toHaveBeenCalledTimes(1);
    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.stringContaining('Conversation id: thread-m1'),
    );
  });

  it('searches sent-record tasks using the sent message ids of the thread', async () => {
    const sentMessageSearch = jest.fn(async () => [taskB]);
    const sentMessagesOfThread = jest.fn(async () => [
      { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
    ]);
    const fakes = fakesWith({
      sentMessageSearch,
      sentMessagesOfThread,
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    await run(fakes, [message('m1')]);

    expect(sentMessagesOfThread).toHaveBeenCalledWith('thread-m1');
    expect(sentMessageSearch).toHaveBeenCalledWith(project.taskRepository, [
      { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
    ]);
  });

  it('keeps the body-line match behavior when no sent-record task is found', async () => {
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      sentMessageSearch: jest.fn(async () => []),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await run(fakes, [message('m1')]);

    expect(fakes.comment).toHaveBeenCalledTimes(1);
    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.stringContaining('Conversation id: thread-m1'),
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
        createdTask: false,
      },
    ]);
  });

  it('retries a single thread match when triage fails without commenting or waking', async () => {
    const fakes = fakesWith({
      recordingSearch: jest.fn(async (_repo: string, text: string) =>
        text === 'thread-m1' ? [taskA] : [],
      ),
      triage: jest.fn(async () => {
        throw new Error('model unavailable');
      }),
    });
    const result = await run(fakes, [message('m1')]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'failed',
        reason: 'model unavailable',
      },
    ]);
    expect([...fakes.processed]).toEqual([]);
  });

  it('retries a single thread match when triage gives no judgement without commenting or waking', async () => {
    const fakes = fakesWith({
      recordingSearch: jest.fn(async (_repo: string, text: string) =>
        text === 'thread-m1' ? [taskA] : [],
      ),
    });
    const result = await run(fakes, [message('m1')]);
    expect(fakes.triage).toHaveBeenCalledTimes(2);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'unjudged',
        reason: 'triage returned no judgement for this message',
      },
    ]);
  });

  it('never sends a skipped message to triage and marks it processed', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('m1', { labelIds: ['Label_2'] }),
      message('m2', { isSentByMailbox: true }),
    ]);
    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.search).not.toHaveBeenCalled();
    expect(result.outcomes.map((o) => o.outcome)).toEqual([
      'skipped',
      'skipped',
    ]);
    expect([...fakes.processed]).toEqual(['gmail:m1', 'gmail:m2']);
  });

  it('checks calendar invitations before triage while processing plain messages', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('calendar-1', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Updated invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      }),
      message('plain-1', { subject: 'Weekly sync' }),
    ]);
    expect(fakes.triage).toHaveBeenCalledTimes(2);
    const searchedConversationIds = fakes.recordingSearch.mock.calls.map(
      ([, text]) => String(text),
    );
    expect(searchedConversationIds).not.toContain('thread-calendar-1');
    expect(searchedConversationIds).toContain('thread-plain-1');
    const searchedTexts = fakes.search.mock.calls.map(([, text]) =>
      String(text),
    );
    expect(searchedTexts).toContain('sender@example.com');
    expect([...fakes.processed]).toEqual([]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-1',
        outcome: 'calendarInvitationCheckUnavailable',
      },
      {
        messageKey: 'gmail:plain-1',
        outcome: 'unjudged',
        reason: 'triage returned no judgement for this message',
      },
    ]);
  });

  it('checks a calendar sender invitation as unavailable without an owner calendar repository', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('calendar-sender-invitation', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      }),
    ]);

    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-sender-invitation',
        outcome: 'calendarInvitationCheckUnavailable',
      },
    ]);
  });

  it('handles an invitation identified by the calendar Sender header', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('calendar-header-invitation', {
        senderAddress: 'someone@example.com',
        senderHeaderAddress: 'calendar-notification@google.com',
        subject:
          'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      }),
    ]);

    expect(fakes.triage).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-header-invitation',
        outcome: 'calendarInvitationCheckUnavailable',
      },
    ]);
  });

  it('handles a reply identified by the calendar Sender header without action', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('calendar-header-reply', {
        senderAddress: 'someone@example.com',
        senderHeaderAddress: 'calendar-notification@google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
        body: 'Invitation from Google Calendar\nYou have accepted this invitation',
      }),
    ]);

    expect(fakes.triage).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual(['gmail:calendar-header-reply']);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-header-reply',
        outcome: 'calendarReplyNoAction',
      },
    ]);
  });

  it('triages an invitation when the Sender header is not a calendar sender', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('non-calendar-header-invitation', {
        senderAddress: 'someone@example.com',
        senderHeaderAddress: 'someone@example.org',
        subject:
          'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      }),
    ]);

    expect(fakes.triage).toHaveBeenCalledTimes(2);
    expect([...fakes.processed]).toEqual([]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:non-calendar-header-invitation',
        outcome: 'unjudged',
        reason: 'triage returned no judgement for this message',
      },
    ]);
  });

  it.each([
    {
      name: 'accepted reply from the guest address',
      senderAddress: 'notifier@calendar.google.com',
      subject:
        'Accepted: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
    },
    {
      name: 'declined reply from another sender domain',
      senderAddress: 'notifier@notifications.google.com',
      subject:
        'Declined: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+5:30) (Calendar Owner)',
    },
    {
      name: 'tentatively accepted reply with a negative offset',
      senderAddress: 'notifier@calendar.google.com',
      subject:
        'Tentatively accepted: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT-8) (Calendar Owner)',
    },
  ])(
    'excludes the $name before triage and marks it processed',
    async ({ senderAddress, subject }) => {
      const fakes = fakesWith();
      const result = await run(fakes, [
        message('calendar-rsvp-1', {
          senderAddress,
          subject,
          body: 'Invitation from Google Calendar\nYou have accepted this invitation',
        }),
      ]);
      expect(fakes.triage).not.toHaveBeenCalled();
      expect(fakes.search).not.toHaveBeenCalled();
      expect([...fakes.processed]).toEqual(['gmail:calendar-rsvp-1']);
      expect(result.outcomes).toEqual([
        {
          messageKey: 'gmail:calendar-rsvp-1',
          outcome: 'calendarReplyNoAction',
        },
      ]);
    },
  );

  it('treats a calendar reply without a responder comment as no action', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('calendar-reply-no-comment', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
        body: 'Invitation from Google Calendar\nYou have accepted this invitation',
      }),
    ]);
    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-no-comment',
        outcome: 'calendarReplyNoAction',
      },
    ]);
  });

  it('records a responder comment on the first matching open task', async () => {
    const matchingTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/1',
      title: 'Weekly sync',
    };
    const fakes = fakesWith({ search: jest.fn(async () => [matchingTask]) });
    const result = await run(fakes, [
      message('calendar-reply-comment', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
        body: 'Example Guest has accepted this invitation.\nInvitation from Google Calendar\nPlease share the agenda.',
      }),
    ]);
    expect(fakes.search).toHaveBeenCalledWith(
      project.taskRepository,
      'Weekly sync',
      { includeTitle: true },
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      matchingTask.issueUrl,
      'Please share the agenda.',
    );
    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-comment',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: matchingTask.issueUrl,
      },
    ]);
  });

  it('records a responder comment for a Japanese booking-page calendar reply', async () => {
    const matchingTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/3',
      title: 'Weekly sync',
    };
    const fakes = fakesWith({ search: jest.fn(async () => [matchingTask]) });
    const result = await run(fakes, [
      message('calendar-reply-japanese-booking-page', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          '承諾: Weekly sync - 2026/12/23 (水) 18:00 ～ 18:30 (JST) (Someone)',
        body: 'Example Guestさんがこの招待を承諾しました。\nPlease share the agenda.\n\nWeekly sync\n2026/12/23 (水) 18:00 ～ 18:30 (JST)\nGoogle Meet に参加する\nhttps://meet.example.com/x\nExample Guest - guest@example.com',
      }),
    ]);

    expect(fakes.search).toHaveBeenCalledWith(
      project.taskRepository,
      'Weekly sync',
      { includeTitle: true },
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      matchingTask.issueUrl,
      'Please share the agenda.',
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-japanese-booking-page',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: matchingTask.issueUrl,
      },
    ]);
  });

  it('records only the written answer from a Japanese booking-page calendar reply', async () => {
    const matchingTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/4',
      title: 'Example Company Meeting',
    };
    const fakes = fakesWith({ search: jest.fn(async () => [matchingTask]) });
    const result = await run(fakes, [
      message('calendar-reply-japanese-booking-answer', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          '承諾: Example Company Meeting - 2026/12/22 (火) 12:00 ～ 13:00 (JST) (Example Guest)',
        body: [
          'Example Guest さんがこの招待を受諾しました。',
          'Example Company Meeting 60分 (Example Guest)',
          '2026/12/22 (火曜日) ⋅ 12:00 ～ 13:00',
          'Google Meet に参加する',
          'https://meet.example.com/abc-def',
          '電話で参加',
          'PIN: 1234567890',
          '予約者:',
          'Example Guest',
          'guest@example.com',
          '会社名',
          'Example Company Inc.',
          'お打ち合わせの準備のため、ご相談になりたいことをお書きください',
          '①Example reason',
          '②Example follow-up',
          '',
          'Example Company の担当の Example Host が、Google Meet でお話を伺います。',
          'キャンセルまたは別の予定を予約',
          'https://calendar.example.com/booking',
        ].join('\n'),
      }),
    ]);

    expect(fakes.comment).toHaveBeenCalledWith(
      matchingTask.issueUrl,
      '①Example reason\n②Example follow-up',
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-japanese-booking-answer',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: matchingTask.issueUrl,
      },
    ]);
  });

  it('marks a calendar reply processed after recording its responder comment', async () => {
    const matchingTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/2',
      title: 'Weekly sync',
    };
    const fakes = fakesWith({ search: jest.fn(async () => [matchingTask]) });
    const result = await run(fakes, [
      message('calendar-reply-comment-processed', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
        body: 'Example Guest has accepted this invitation.\nInvitation from Google Calendar\nPlease share the agenda.',
      }),
    ]);

    expect(fakes.comment).toHaveBeenCalledWith(
      matchingTask.issueUrl,
      'Please share the agenda.',
    );
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-comment-processed',
    ]);
    expect(fakes.markProcessed.mock.invocationCallOrder[0]).toBeGreaterThan(
      fakes.comment.mock.invocationCallOrder[0],
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-comment-processed',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: matchingTask.issueUrl,
      },
    ]);
  });

  it('leaves a responder comment unprocessed when no matching open task exists', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('calendar-reply-unrecorded', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Declined: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
        body: 'Example Guest has accepted this invitation.\nI cannot attend this week.',
      }),
    ]);
    expect(fakes.search).toHaveBeenCalledWith(
      project.taskRepository,
      'Weekly sync',
      { includeTitle: true },
    );
    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-unrecorded',
        outcome: 'calendarReplyCommentUnrecorded',
        responderComment: 'I cannot attend this week.',
      },
    ]);
    expect([...fakes.processed]).toEqual([]);
  });

  it('does not route a standard English calendar reply body to a task', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('calendar-reply-standard', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Team sync @ Mon Dec 21, 2026 10:00am - 11:00am (GMT+09:00) Tokyo',
        body: [
          'someone@example.org has accepted this invitation.',
          'Invitation from Google Calendar',
          'You are receiving this email because you are an attendee on the event.',
          'View all guest info',
          'Forwarding this invitation',
          'When',
          'Mon Dec 21, 2026 10:00am - 11:00am',
          'Who',
          'Organizer',
          'Guests',
          'Calendar',
          'Join with Google Meet',
          'https://meet.google.com/example',
          'Reply for Team sync',
        ].join('\n'),
      }),
    ]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual(['gmail:calendar-reply-standard']);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-standard',
        outcome: 'calendarReplyNoAction',
      },
    ]);
  });

  it('records only free text after the English reply status sentence', async () => {
    const fakes = fakesWith({ search: jest.fn(async () => [taskA]) });
    const result = await run(fakes, [
      message('calendar-reply-free-text', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Team sync @ Mon Dec 21, 2026 10:00am - 11:00am (GMT+09:00) Tokyo',
        body: [
          'someone@example.org has accepted this invitation.',
          'Can we move this to tomorrow?',
          'Invitation from Google Calendar',
          'When',
          'Mon Dec 21, 2026 10:00am - 11:00am',
          'Who',
          'Guests',
          'Join with Google Meet',
          'https://meet.google.com/example',
          'Reply for Team sync',
        ].join('\n'),
      }),
    ]);
    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      'Can we move this to tomorrow?',
    );
    expect([...fakes.processed]).toEqual(['gmail:calendar-reply-free-text']);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-free-text',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: taskA.issueUrl,
      },
    ]);
  });

  it('does not treat the event details of a reply without a status sentence as a responder comment', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [taskA]),
    });
    const result = await run(fakes, [
      message('calendar-reply-event-details-without-status', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
        body: [
          'Weekly sync',
          'Thu 17 Dec 2026 11am - 11:30am',
          'Join by phone',
          '+1 555 0100',
          'Organizer',
          'guest@example.org',
          'Guests',
          'guest@example.org - organizer',
          'Invitation from Google Calendar',
          'You are receiving this email because you are an attendee on the event.',
        ].join('\n'),
      }),
    ]);

    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-event-details-without-status',
        outcome: 'calendarReplyNoAction',
      },
    ]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-event-details-without-status',
    ]);
  });

  it('does not treat a Japanese reply without a booking prompt as a responder comment', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [{ ...taskA, title: 'Weekly sync' }]),
    });
    const result = await run(fakes, [
      message('calendar-reply-japanese-without-booking-prompt', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
        body: [
          'someone@example.com が招待を承諾しました。',
          '日時: 2026年12月17日(木) 11:00～11:30',
          '参加者: guest@example.org',
          '主催者: guest@example.org',
          'Google Calendar からの通知です。',
        ].join('\n'),
      }),
    ]);

    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-japanese-without-booking-prompt',
        outcome: 'calendarReplyNoAction',
      },
    ]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-japanese-without-booking-prompt',
    ]);
  });

  it('does not treat Japanese status and event lines without a booking prompt as a responder comment', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [{ ...taskA, title: 'Weekly sync' }]),
    });
    const result = await run(fakes, [
      message(
        'calendar-reply-japanese-status-and-event-lines-without-booking-prompt',
        {
          senderAddress: 'notifier@calendar.google.com',
          subject:
            'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
          body: [
            'someone@example.com が招待を承諾しました。',
            '場所: guest@example.org',
            '会議URL: guest@example.org',
            '出席者: guest@example.org',
            '招待者: guest@example.org',
            'Google Calendar からの通知です。',
          ].join('\n'),
        },
      ),
    ]);

    expect(result.outcomes).toEqual([
      {
        messageKey:
          'gmail:calendar-reply-japanese-status-and-event-lines-without-booking-prompt',
        outcome: 'calendarReplyNoAction',
      },
    ]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-japanese-status-and-event-lines-without-booking-prompt',
    ]);
  });

  it('does not treat labelled event lines of a Japanese reply as a responder comment', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [{ ...taskA, title: 'Weekly sync' }]),
    });
    const result = await run(fakes, [
      message('calendar-reply-japanese-labelled-event-lines', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
        body: [
          'someone@example.com が招待を承諾しました。',
          '場所: 会議室A',
          '会議URL: https://calendar.example.com/room',
          '出席者: guest@example.org',
          'Google Calendar からの通知です。',
        ].join('\n'),
      }),
    ]);

    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-japanese-labelled-event-lines',
        outcome: 'calendarReplyNoAction',
      },
    ]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-japanese-labelled-event-lines',
    ]);
  });

  it('does not treat a status line followed by name and date labels as a responder comment', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [{ ...taskA, title: 'Weekly sync' }]),
    });
    const result = await run(fakes, [
      message('calendar-reply-japanese-status-name-date-labels', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
        body: [
          'ゲストさんがこの招待を受諾しました。',
          '会議名: Weekly sync',
          '開催日: 2026/12/17 11:00-11:30 (JST)',
        ].join('\n'),
      }),
    ]);

    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-japanese-status-name-date-labels',
        outcome: 'calendarReplyNoAction',
      },
    ]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-japanese-status-name-date-labels',
    ]);
  });

  it('marks a plain English acceptance with an unverified layout as processed', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [taskA]),
    });
    const result = await run(fakes, [
      message('calendar-reply-blank-before-details', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
        body: [
          'someone@example.com has accepted this invitation.',
          '',
          'Weekly sync',
          'Thu 17 Dec 2026 · 11am - 11:30am',
          'Join by phone',
          '+1 555 0100',
          'Passcode: 123456',
          'Organizer',
          'guest@example.org',
          'Guests',
          'guest@example.org - organizer',
          'Invitation from Google Calendar: https://calendar.example.com/invite',
          'You are receiving this email because you are an attendee on the event.',
        ].join('\n'),
      }),
    ]);

    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-blank-before-details',
        outcome: 'calendarReplyLayoutUnverified',
      },
    ]);
    expect(fakes.markProcessed).toHaveBeenCalledWith([
      'gmail:calendar-reply-blank-before-details',
    ]);
    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(fakes.search).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-blank-before-details',
    ]);
  });

  it('marks an English reply with unverified layout as processed', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('calendar-reply-blank-before-comment', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Wed Dec 23, 2026 10am - 11am (GMT+09:00)',
        body: [
          'someone@example.com has accepted this invitation.',
          '',
          'Please bring the draft.',
          '',
          'View all guest info',
        ].join('\n'),
      }),
    ]);

    expect(fakes.comment).not.toHaveBeenCalled();
    expect(fakes.markProcessed).toHaveBeenCalledWith([
      'gmail:calendar-reply-blank-before-comment',
    ]);
    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.search).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-blank-before-comment',
    ]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-blank-before-comment',
        outcome: 'calendarReplyLayoutUnverified',
      },
    ]);
  });

  it('records the free text directly after the English status sentence as the responder comment', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [taskA]),
    });
    const result = await run(fakes, [
      message('calendar-reply-comment-before-details', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
        body: [
          'someone@example.com has accepted this invitation.',
          'Can we move this to tomorrow?',
          '',
          'Weekly sync',
          'Thu 17 Dec 2026 · 11am - 11:30am',
          'Join by phone',
          '+1 555 0100',
          'Passcode: 123456',
          'Organizer',
          'guest@example.org',
          'Guests',
          'guest@example.org - organizer',
          'Invitation from Google Calendar: https://calendar.example.com/invite',
          'You are receiving this email because you are an attendee on the event.',
        ].join('\n'),
      }),
    ]);

    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      'Can we move this to tomorrow?',
    );
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-comment-before-details',
    ]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-comment-before-details',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: taskA.issueUrl,
      },
    ]);
  });

  it('does not record a guest email line of a plain English acceptance as the responder comment', async () => {
    const fakes = fakesWith({ search: jest.fn(async () => [taskA]) });
    const result = await run(fakes, [
      message('calendar-reply-guest-email', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
        body: [
          'someone@example.com has accepted this invitation.',
          'Invitation from Google Calendar',
          'You are receiving this email because you are an attendee on the event.',
          'View all guest info',
          'Forwarding this invitation',
          'When',
          'Thu 17 Dec 2026 11am - 11:30am',
          'Who',
          'Organizer',
          'Guests',
          'guest@example.org',
          'Calendar',
          'Join with Google Meet',
          'https://meet.google.com/example',
          'Reply for Weekly sync',
        ].join('\n'),
      }),
    ]);

    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual(['gmail:calendar-reply-guest-email']);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-guest-email',
        outcome: 'calendarReplyNoAction',
      },
    ]);
  });

  it('does not mark a calendar reply processed when recording its responder comment fails', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [taskA]),
      comment: jest.fn(async () => {
        throw new Error('comment unavailable');
      }),
    });
    const result = await run(fakes, [
      message('calendar-reply-comment-failed', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
        body: 'Example Guest has accepted this invitation.\nInvitation from Google Calendar\nPlease share the agenda.',
      }),
    ]);

    expect([...fakes.processed]).toEqual([]);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-comment-failed',
        outcome: 'failed',
        reason: 'comment unavailable',
      },
    ]);
  });

  it('triages a Japanese calendar reply from a normal sender', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('calendar-reply-japanese', {
        senderAddress: 'someone@example.org',
        subject: '承諾: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
        body: '了解しました。',
      }),
    ]);
    expect(fakes.triage).toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-japanese',
        outcome: 'unjudged',
        reason: 'triage returned no judgement for this message',
      },
    ]);
    expect([...fakes.processed]).toEqual([]);
  });

  it('triages a Slack message whose subject starts with a calendar prefix', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('slack-1', {
        channel: 'slack',
        senderAddress: 'someone@example.com',
        subject: 'New invitation: Weekly sync',
      }),
    ]);
    expect(fakes.triage).toHaveBeenCalled();
    expect(result.outcomes).not.toContainEqual({
      messageKey: 'slack:slack-1',
      outcome: 'calendarNotificationExcluded',
    });
    expect([...fakes.processed]).not.toContain('slack:slack-1');
  });

  it.each([
    {
      name: 'an invitation subject',
      subject: 'Invitation: Team sync',
      body: 'body',
    },
    {
      name: 'a reply subject',
      subject: '承諾: Team sync',
      body: 'Can we move this to tomorrow?',
    },
  ])('triages a non-calendar sender with $name', async ({ subject, body }) => {
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => []),
    });
    const result = await run(fakes, [
      message('non-calendar-prefix', {
        senderAddress: 'someone@example.org',
        subject,
        body,
      }),
    ]);
    expect(fakes.triage).toHaveBeenCalled();
    expect(fakes.ownerCalendarRepository).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([]);
    expect(result.outcomes[0]).toEqual({
      messageKey: 'gmail:non-calendar-prefix',
      outcome: 'unjudged',
      reason: 'triage returned no judgement for this message',
    });
  });

  it('skips a draft message without triaging it and marks it processed', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('draft-1', { labelIds: ['DRAFT'] }),
    ]);
    expect(fakes.triage).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      { messageKey: 'gmail:draft-1', outcome: 'skipped', reason: 'draft' },
    ]);
    expect([...fakes.processed]).toEqual(['gmail:draft-1']);
  });

  it('queues a wake when triage chooses action on the single thread match', async () => {
    const fakes = fakesWith({
      recordingSearch: jest.fn(async (_repo: string, text: string) =>
        text === 'thread-m1' ? [taskA] : [taskB],
      ),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const result = await run(fakes, [message('m1')]);
    expect(fakes.recordingSearch).toHaveBeenCalledTimes(1);
    expect(fakes.triage).toHaveBeenCalledTimes(1);
    const candidateUrls = triagePromptAt(fakes.triage, 0)
      .split('\n')
      .filter((line) => line.startsWith('  - https://'))
      .map((line) => line.trim().split(' ')[1]);
    expect(candidateUrls).toEqual([taskA.issueUrl]);
    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.stringContaining('Conversation id: thread-m1'),
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
        createdTask: false,
      },
    ]);
    expect([...fakes.processed]).toEqual(['gmail:m1']);
  });

  it('sends unmatched messages to one triage call and acts on the judgement', async () => {
    const fakes = fakesWith({
      search: jest.fn(async (_repo: string, text: string) =>
        text === 'sender@example.com' ? [taskB] : [],
      ),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskB.issueUrl,
            },
            { messageId: 'm2', category: 'ignore', candidateIssueUrl: null },
          ],
        }),
        inputTokens: 100,
        outputTokens: 20,
      })),
    });
    const result = await run(fakes, [message('m1'), message('m2')]);
    expect(fakes.triage).toHaveBeenCalledTimes(1);
    expect(result.triageUsages).toEqual([
      { inputTokens: 100, outputTokens: 20 },
    ]);
    expect(fakes.comment).toHaveBeenCalledWith(
      taskB.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'actionOnExistingTask',
        issueUrl: taskB.issueUrl,
      },
      { messageKey: 'gmail:m2', outcome: 'ignored' },
    ]);
    expect([...fakes.processed].sort()).toEqual(['gmail:m1', 'gmail:m2']);
  });

  it('retries only unjudged messages and acts on the retry judgement', async () => {
    const fakes = fakesWith({
      triage: jest.fn(async ({ prompt }: { prompt: string }) => {
        if (prompt.includes('messageId: m1')) {
          return {
            rawText: JSON.stringify({
              judgements: [
                {
                  messageId: 'm1',
                  category: 'ignore',
                  candidateIssueUrl: null,
                },
              ],
            }),
            inputTokens: 10,
            outputTokens: 2,
          };
        }
        return {
          rawText: JSON.stringify({
            judgements: [
              { messageId: 'm2', category: 'ignore', candidateIssueUrl: null },
            ],
          }),
          inputTokens: 11,
          outputTokens: 3,
        };
      }),
    });
    const result = await run(fakes, [message('m1'), message('m2')]);
    const firstPrompt = triagePromptAt(fakes.triage, 0);
    const retryPrompt = triagePromptAt(fakes.triage, 1);
    expect(fakes.triage).toHaveBeenCalledTimes(2);
    expect(firstPrompt).not.toContain(
      'Your previous reply could not be parsed. Reply with only the JSON object: no prose, no code fence.',
    );
    expect(retryPrompt).toContain(
      'Your previous reply could not be parsed. Reply with only the JSON object: no prose, no code fence.',
    );
    expect(retryPrompt).toContain('messageId: m2');
    expect(retryPrompt).not.toContain('messageId: m1');
    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual([
      'ignored',
      'ignored',
    ]);
    expect([...fakes.processed].sort()).toEqual(['gmail:m1', 'gmail:m2']);
  });

  it('leaves a message unjudged and unprocessed when the retry also fails to judge it', async () => {
    const fakes = fakesWith({
      triage: jest
        .fn()
        .mockResolvedValueOnce({
          rawText: JSON.stringify({
            judgements: [
              { messageId: 'm1', category: 'ignore', candidateIssueUrl: null },
            ],
          }),
          inputTokens: 10,
          outputTokens: 2,
        })
        .mockResolvedValueOnce({
          rawText: '{"judgements":[]}',
          inputTokens: 11,
          outputTokens: 3,
        }),
    });
    const result = await run(fakes, [message('m1'), message('m2')]);
    expect(fakes.triage).toHaveBeenCalledTimes(2);
    expect(result.outcomes).toContainEqual({
      messageKey: 'gmail:m2',
      outcome: 'unjudged',
      reason: 'triage returned no judgement for this message',
    });
    expect([...fakes.processed]).toEqual(['gmail:m1']);
  });

  it('does not retry when every message is judged on the first call', async () => {
    const fakes = fakesWith({
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'ignore', candidateIssueUrl: null },
            { messageId: 'm2', category: 'ignore', candidateIssueUrl: null },
          ],
        }),
        inputTokens: 10,
        outputTokens: 2,
      })),
    });
    await run(fakes, [message('m1'), message('m2')]);
    expect(fakes.triage).toHaveBeenCalledTimes(1);
  });

  it('creates one task per same sender and same thread, and comments the rest onto it', async () => {
    const fakes = fakesWith({
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'action', candidateIssueUrl: 'new' },
            { messageId: 'm2', category: 'action', candidateIssueUrl: 'new' },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const sameThread = [
      message('m1', { conversationId: 'same-thread' }),
      message('m2', { conversationId: 'same-thread' }),
    ];
    const result = await run(fakes, sameThread);
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        taskRepository: project.taskRepository,
        labelNames: ['inbound-message'],
      }),
    );
    expect(result.outcomes.map((o) => o.outcome)).toEqual([
      'taskCreated',
      'actionOnExistingTask',
    ]);
  });

  it('uses the acceptance title and preserves the conversation id in a newly created task', async () => {
    const fakes = fakesWith({
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'action', candidateIssueUrl: 'new' },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    await run(fakes, [
      message('m1', {
        senderAddress: 'a@example.com',
        senderDisplayName: '山田 太郎',
        subject: '',
        body: '  こんにちは\n\n世界  ',
      }),
    ]);
    expect(fakes.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ title: '山田 太郎: こんにちは 世界' }),
    );
    expect(JSON.stringify(fakes.createTask.mock.calls)).toContain(
      'Conversation id: thread-m1',
    );
  });

  it.each([
    {
      name: 'matching rule',
      newTaskLabelRules: [
        { titleIncludesAny: ['voicemail'], labelNames: ['chore'] },
      ],
      expectedLabels: ['inbound-message', 'chore'],
    },
    {
      name: 'no matching rule',
      newTaskLabelRules: [],
      expectedLabels: ['inbound-message'],
    },
  ])(
    'passes merged labels to createTask for $name',
    async ({ newTaskLabelRules, expectedLabels }) => {
      const fakes = fakesWith({
        triage: jest.fn(async () => ({
          rawText: JSON.stringify({
            judgements: [
              { messageId: 'm1', category: 'action', candidateIssueUrl: 'new' },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        })),
      });
      await runWithProject(
        fakes,
        [message('m1', { subject: 'voicemail from caller' })],
        { ...project, newTaskLabelRules },
      );
      expect(fakes.createTask).toHaveBeenCalledWith(
        expect.objectContaining({ labelNames: expectedLabels }),
      );
    },
  );

  it('leaves messages unprocessed when triage fails, and reports each as failed', async () => {
    const fakes = fakesWith({
      triage: jest.fn(async () => {
        throw new Error('claude exited 1');
      }),
    });
    const result = await run(fakes, [message('m1')]);
    expect(fakes.processed.size).toBe(0);
    expect(result.outcomes).toEqual([
      { messageKey: 'gmail:m1', outcome: 'failed', reason: 'claude exited 1' },
    ]);
  });

  it('leaves a message the triage did not judge unprocessed', async () => {
    const fakes = fakesWith({
      triage: jest.fn(async () => ({
        rawText: '{"judgements":[]}',
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const result = await run(fakes, [message('m1')]);
    expect(fakes.processed.size).toBe(0);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'unjudged',
        reason: 'triage returned no judgement for this message',
      },
    ]);
  });

  it('collects a failure for one message and still processes the rest', async () => {
    const fakes = fakesWith({
      recordingSearch: jest.fn(async (_repo: string, text: string) => {
        if (text === 'thread-m1') throw new Error('search rate limited');
        return [];
      }),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            { messageId: 'm2', category: 'ignore', candidateIssueUrl: null },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });
    const result = await run(fakes, [message('m1'), message('m2')]);
    const outcomes: InboundMessageOutcome[] = result.outcomes;
    expect(outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'failed',
        reason: 'search rate limited',
      },
      { messageKey: 'gmail:m2', outcome: 'ignored' },
    ]);
  });

  it('does not reprocess a message already in the state', async () => {
    const fakes = fakesWith();
    fakes.processed.add('gmail:m1');
    const result = await run(fakes, [message('m1')]);
    expect(fakes.search).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([]);
  });

  it('checks the owner calendar and records no conflict without triage or writes', async () => {
    const ownerCalendarRepository = jest.fn(async () => [
      {
        title: '[HOLD] Weekly sync',
        startIso: '2026-12-17T02:05:00Z',
        endIso: '2026-12-17T02:20:00Z',
      },
      {
        title: 'Weekly sync',
        startIso: '2026-12-17T02:05:00Z',
        endIso: '2026-12-17T02:20:00Z',
      },
    ]);
    const fakes = fakesWith({ ownerCalendarRepository });
    const result = await run(fakes, [
      message('invitation-1', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      }),
    ]);
    expect(ownerCalendarRepository).toHaveBeenCalledWith({
      startIso: '2026-12-17T02:00:00.000Z',
      endIso: '2026-12-17T02:30:00.000Z',
    });
    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-1',
        outcome: 'calendarInvitationNoConflict',
      },
    ]);
  });

  it('excludes the owner mirror event for a Japanese-subject invitation', async () => {
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => [
        {
          title: '[HOLD] mirror@example.com Example weekly sync',
          startIso: '2026-12-23T01:00:00Z',
          endIso: '2026-12-23T02:00:00Z',
        },
      ]),
    });
    const result = await run(fakes, [
      message('invitation-japanese-owner-mirror', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          '招待 - 更新: Example weekly sync - 2026/12/23 (水) 10:00 ～ 11:00 (JST)',
      }),
    ]);

    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-japanese-owner-mirror',
        outcome: 'calendarInvitationNoConflict',
      },
    ]);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:invitation-japanese-owner-mirror',
    ]);
  });

  it('creates a conflict task for a Japanese-subject invitation that overlaps an owner event', async () => {
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => [
        {
          title: 'Team review',
          startIso: '2026-12-17T02:05:00Z',
          endIso: '2026-12-17T02:20:00Z',
        },
      ]),
    });
    const result = await run(fakes, [
      message('invitation-japanese', {
        senderAddress: 'notifier@calendar.google.com',
        subject: '招待: 定例 - 2026/12/17 (木) 11:00 ～ 11:30 (JST) (someone)',
      }),
    ]);
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Calendar conflict: 定例' }),
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-japanese',
        outcome: 'calendarInvitationConflictTaskCreated',
      },
    ]);
  });

  it('creates a conflict task for a no-colon Japanese-subject invitation that overlaps an owner event', async () => {
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => [
        {
          title: 'Other meeting',
          startIso: '2026-12-23T01:05:00Z',
          endIso: '2026-12-23T01:20:00Z',
        },
      ]),
    });
    const result = await run(fakes, [
      message('invitation-japanese-no-colon-conflict', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          '招待状 Example weekly sync - 2026/12/23 (水) 10:00 ～ 11:00 (JST)',
      }),
    ]);
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Calendar conflict: Example weekly sync',
      }),
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-japanese-no-colon-conflict',
        outcome: 'calendarInvitationConflictTaskCreated',
      },
    ]);
  });

  it('records no conflict for a no-colon Japanese-subject invitation without an overlap', async () => {
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => [
        {
          title: 'Other meeting',
          startIso: '2026-12-23T03:05:00Z',
          endIso: '2026-12-23T03:20:00Z',
        },
      ]),
    });
    const result = await run(fakes, [
      message('invitation-japanese-no-colon-no-conflict', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          '招待状 Example weekly sync - 2026/12/23 (水) 10:00 ～ 11:00 (JST)',
      }),
    ]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-japanese-no-colon-no-conflict',
        outcome: 'calendarInvitationNoConflict',
      },
    ]);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:invitation-japanese-no-colon-no-conflict',
    ]);
  });

  it('leaves a no-colon canceled Japanese-subject invitation unprocessed because its time cannot be checked', async () => {
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => []),
    });
    const result = await run(fakes, [
      message('invitation-japanese-no-colon-unavailable', {
        senderAddress: 'notifier@calendar.google.com',
        subject: 'キャンセルされた予定 Example weekly sync',
      }),
    ]);
    expect([...fakes.processed]).toEqual([]);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-japanese-no-colon-unavailable',
        outcome: 'calendarInvitationCheckUnavailable',
      },
    ]);
  });

  it('leaves a recurring Japanese-subject invitation unprocessed because its time cannot be checked', async () => {
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => []),
    });
    const result = await run(fakes, [
      message('invitation-japanese-weekly', {
        senderAddress: 'notifier@calendar.google.com',
        subject: '招待 - 更新: 定例 - 毎週 11:00～11:30 金曜日 (JST) (someone)',
      }),
    ]);
    expect([...fakes.processed]).toEqual([]);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-japanese-weekly',
        outcome: 'calendarInvitationCheckUnavailable',
      },
    ]);
  });

  it('does not create a second conflict task when the processed-state write fails after the task is created', async () => {
    const events = jest.fn(async () => [
      {
        title: 'Team review',
        startIso: '2026-12-17T02:05:00Z',
        endIso: '2026-12-17T02:20:00Z',
      },
    ]);
    const failingFakes = fakesWith({
      ownerCalendarRepository: events,
      markProcessed: jest.fn(async () => {
        throw new Error('state write failed');
      }),
    });
    const release = jest.fn();
    const invitation = message('invitation-state-write', {
      senderAddress: 'notifier@calendar.google.com',
      subject:
        'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
    });
    const firstRun = await useCaseWith(failingFakes).execute({
      project,
      triageModel: 'claude-haiku-5-5',
      criteriaText: 'criteria',
      messages: [invitation],
      reserveNewTask: () => true,
      releaseNewTaskReservation: release,
    });
    expect(failingFakes.createTask).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    expect(firstRun.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-state-write',
        outcome: 'failed',
        reason: 'state write failed',
      },
    ]);

    const retryFakes = fakesWith({
      ownerCalendarRepository: events,
      search: jest.fn(async () => [
        {
          issueUrl: 'https://github.com/o/r/issues/9',
          title: 'Calendar conflict: Weekly sync',
        },
      ]),
    });
    const retryRun = await run(retryFakes, [invitation]);
    expect(retryFakes.createTask).not.toHaveBeenCalled();
    expect(retryFakes.comment).toHaveBeenCalledTimes(1);
    expect(retryRun.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-state-write',
        outcome: 'calendarInvitationConflictRecorded',
        issueUrl: 'https://github.com/o/r/issues/9',
      },
    ]);
  });

  it('does not repeat a responder comment when the processed-state write fails after posting it', async () => {
    const failingFakes = fakesWith({
      search: jest.fn(async () => [taskA]),
      markProcessed: jest.fn(async () => {
        throw new Error('state write failed');
      }),
    });
    const reply = message('calendar-reply-state-write', {
      senderAddress: 'notifier@calendar.google.com',
      subject: 'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
      body: 'Example Guest has accepted this invitation.\nInvitation from Google Calendar\nPlease share the agenda.',
    });
    const firstRun = await run(failingFakes, [reply]);
    expect(failingFakes.comment).toHaveBeenCalledTimes(1);
    expect(firstRun.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-state-write',
        outcome: 'failed',
        reason: 'state write failed',
      },
    ]);

    const retryFakes = fakesWith({
      search: jest.fn(async () => [taskA]),
      taskHasComment: jest.fn(async () => true),
    });
    const retryRun = await run(retryFakes, [reply]);
    expect(retryFakes.comment).not.toHaveBeenCalled();
    expect(retryRun.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-state-write',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: taskA.issueUrl,
      },
    ]);
  });

  it('does not post a responder comment again when the open task already holds it', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [taskA]),
      taskHasComment: jest.fn(async () => true),
    });
    const result = await run(fakes, [
      message('calendar-reply-already-recorded', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Accepted: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
        body: 'Example Guest has accepted this invitation.\nInvitation from Google Calendar\nPlease share the agenda.',
      }),
    ]);
    expect(fakes.taskHasComment).toHaveBeenCalledWith(
      taskA.issueUrl,
      'Please share the agenda.',
    );
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-already-recorded',
    ]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-already-recorded',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: taskA.issueUrl,
      },
    ]);
  });

  it('marks a Japanese calendar reply with no comment as no action', async () => {
    const openTask = {
      issueUrl: 'https://github.com/o/r/issues/1',
      title: '定例会議',
    };
    const fakes = fakesWith({
      search: jest.fn(async () => [openTask]),
    });
    const result = await run(fakes, [
      message('calendar-reply-no-comment', {
        senderAddress: 'notifier@calendar.google.com',
        subject: '承諾: 定例会議 - 2026/12/22 (火) 12:00 ～ 13:00',
        body: [
          'Example Guestさんがこの招待を承諾しました。',
          '',
          '定例会議',
          '2026/12/22 (火) 12:00 ～ 13:00',
          'Google Meet に参加する',
          'https://meet.example.com/x',
          'Example Guest - guest@example.com',
        ].join('\n'),
      }),
    ]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-no-comment',
        outcome: 'calendarReplyNoAction',
      },
    ]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual(['gmail:calendar-reply-no-comment']);
  });

  it('marks a Japanese calendar reply without a blank line as no action', async () => {
    const openTask = {
      issueUrl: 'https://github.com/o/r/issues/1',
      title: '定例会議',
    };
    const fakes = fakesWith({
      search: jest.fn(async () => [openTask]),
    });
    const result = await run(fakes, [
      message('calendar-reply-no-blank-line', {
        senderAddress: 'notifier@calendar.google.com',
        subject: '承諾: 定例会議 - 2026/12/22 (火) 12:00 ～ 13:00',
        body: [
          'Example Guestさんがこの招待を承諾しました。',
          '定例会議',
          '2026/12/22 (火) 12:00 ～ 13:00',
          'Google Meet に参加する',
          'https://meet.example.com/x',
          'Example Guest - guest@example.com',
        ].join('\n'),
      }),
    ]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-no-blank-line',
        outcome: 'calendarReplyNoAction',
      },
    ]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-no-blank-line',
    ]);
  });

  it('posts a Japanese calendar reply comment to the matching open task', async () => {
    const openTask = {
      issueUrl: 'https://github.com/o/r/issues/1',
      title: '定例会議',
    };
    const fakes = fakesWith({
      search: jest.fn(async () => [openTask]),
    });
    const result = await run(fakes, [
      message('calendar-reply-comment', {
        senderAddress: 'notifier@calendar.google.com',
        subject: '承諾: 定例会議 - 2026/12/22 (火) 12:00 ～ 13:00',
        body: [
          'Example Guestさんがこの招待を承諾しました。',
          '',
          '資料: 添付します',
          '定例会議',
          '2026/12/22 (火) 12:00 ～ 13:00',
          'Google Meet に参加する',
          'https://meet.example.com/x',
          'Example Guest - guest@example.com',
        ].join('\n'),
      }),
    ]);
    expect(fakes.comment).toHaveBeenCalledTimes(1);
    expect(fakes.comment).toHaveBeenCalledWith(
      openTask.issueUrl,
      '資料: 添付します',
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-comment',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: openTask.issueUrl,
      },
    ]);
    expect([...fakes.processed]).toEqual(['gmail:calendar-reply-comment']);
  });

  it('posts a Japanese calendar reply comment containing a date-like token', async () => {
    const openTask = {
      issueUrl: 'https://github.com/o/r/issues/1',
      title: '定例会議',
    };
    const fakes = fakesWith({
      search: jest.fn(async () => [openTask]),
    });
    const result = await run(fakes, [
      message('calendar-reply-date-like-comment', {
        senderAddress: 'notifier@calendar.google.com',
        subject: '承諾: 定例会議 - 2026/12/22 (火) 12:00 ～ 13:00',
        body: [
          'Example Guestさんがこの招待を承諾しました。',
          '',
          '来週(月)の午後にお伺いします。',
          '定例会議',
          '2026/12/22 (火) 12:00 ～ 13:00',
          'Google Meet に参加する',
          'https://meet.example.com/x',
          'Example Guest - guest@example.com',
        ].join('\n'),
      }),
    ]);
    expect(fakes.comment).toHaveBeenCalledWith(
      openTask.issueUrl,
      '来週(月)の午後にお伺いします。',
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-date-like-comment',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: openTask.issueUrl,
      },
    ]);
  });

  it('posts a Japanese calendar reply comment before a timezone-suffixed date line', async () => {
    const openTask = {
      issueUrl: 'https://github.com/o/r/issues/1',
      title: '定例会議',
    };
    const fakes = fakesWith({
      search: jest.fn(async () => [openTask]),
    });
    const result = await run(fakes, [
      message('calendar-reply-timezone-suffix-comment', {
        senderAddress: 'notifier@calendar.google.com',
        subject: '承諾: 定例会議 - 2026/12/22 (火) 12:00 ～ 13:00 (JST)',
        body: [
          'Example Guestさんがこの招待を承諾しました。',
          '',
          '連絡は後ほど送ります。',
          '定例会議',
          '2026/12/22 (火) 12:00 ～ 13:00 (JST)',
          'Google Meet に参加する',
          'https://meet.example.com/x',
          'Example Guest - guest@example.com',
        ].join('\n'),
      }),
    ]);

    expect(fakes.comment).toHaveBeenCalledWith(
      openTask.issueUrl,
      '連絡は後ほど送ります。',
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-timezone-suffix-comment',
        outcome: 'calendarReplyCommentRecorded',
        issueUrl: openTask.issueUrl,
      },
    ]);
  });

  it('leaves a reply with no status sentence unrecorded as no action', async () => {
    const openTask = {
      issueUrl: 'https://github.com/o/r/issues/1',
      title: 'Weekly sync',
    };
    const fakes = fakesWith({
      search: jest.fn(async () => [openTask]),
    });
    const result = await run(fakes, [
      message('calendar-reply-without-status-sentence', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Declined: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
        body: [
          'Sounds good, I will join.',
          '',
          'Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9)',
          'Example Guest - guest@example.com',
        ].join('\n'),
      }),
    ]);

    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-without-status-sentence',
    ]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-without-status-sentence',
        outcome: 'calendarReplyNoAction',
      },
    ]);
  });

  it('leaves the observed live Japanese reply layout as no action', async () => {
    const openTask = {
      issueUrl: 'https://github.com/o/r/issues/1',
      title: '定例会議',
    };
    const fakes = fakesWith({
      search: jest.fn(async () => [openTask]),
    });
    const result = await run(fakes, [
      message('calendar-reply-observed-live-japanese-layout', {
        senderAddress: 'notifier@calendar.google.com',
        subject: '承諾: 定例会議 - 2026/12/22 (火) 12:00 ～ 13:00',
        body: [
          'Example Guestさんがこの招待を承諾しました。',
          '',
          '定例会議',
          '2026/12/22 (火) ⋅ 12:00 ～ 13:00',
          'Google Meet',
          'Google Meet に参加する',
          'https://meet.example.com/x',
          '',
          '場所',
          'https://meet.example.com/room',
          '',
          '参加者',
          'Example Guest',
          'guest@example.com',
          '',
          'Example footer text',
        ].join('\n'),
      }),
    ]);

    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-reply-observed-live-japanese-layout',
        outcome: 'calendarReplyNoAction',
      },
    ]);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual([
      'gmail:calendar-reply-observed-live-japanese-layout',
    ]);
  });

  it('records the first open task for an invitation conflict', async () => {
    const invitationTitle = 'Weekly sync';
    const openTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/1',
      title: invitationTitle,
    };
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => [
        {
          title: 'Team review',
          startIso: '2026-12-17T02:05:00Z',
          endIso: '2026-12-17T02:20:00Z',
        },
      ]),
      search: jest.fn(async () => [openTask]),
    });
    const result = await run(fakes, [
      message('invitation-2', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      }),
    ]);
    expect(fakes.search).toHaveBeenCalledWith(
      project.taskRepository,
      invitationTitle,
      { includeTitle: true },
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      openTask.issueUrl,
      expect.stringMatching(/Team review[\s\S]*2026-12-17T02:05:00Z/),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-2',
        outcome: 'calendarInvitationConflictRecorded',
        issueUrl: openTask.issueUrl,
      },
    ]);
  });

  it('records every overlapping event for an invitation conflict', async () => {
    const invitationTitle = 'Example Company Meeting';
    const openTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/5',
      title: invitationTitle,
    };
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => [
        {
          title: 'Other A',
          startIso: '2026-12-17T01:00:00Z',
          endIso: '2026-12-17T01:45:00Z',
        },
        {
          title: 'Other B',
          startIso: '2026-12-17T01:30:00Z',
          endIso: '2026-12-17T02:00:00Z',
        },
      ]),
      search: jest.fn(async () => [openTask]),
    });
    const result = await run(fakes, [
      message('invitation-multiple-conflicts', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Invitation: Example Company Meeting @ Thu 17 Dec 2026 10:15am - 11:15am (GMT+9) (Example Guest)',
      }),
    ]);

    expect(fakes.comment).toHaveBeenCalledWith(
      openTask.issueUrl,
      expect.stringContaining('Other A'),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      openTask.issueUrl,
      expect.stringContaining('Other B'),
    );
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-multiple-conflicts',
        outcome: 'calendarInvitationConflictRecorded',
        issueUrl: openTask.issueUrl,
      },
    ]);
  });

  it('creates one task when an invitation conflict has no open task', async () => {
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => [
        {
          title: 'Team review',
          startIso: '2026-12-17T02:05:00Z',
          endIso: '2026-12-17T02:20:00Z',
        },
      ]),
    });
    const result = await run(fakes, [
      message('invitation-3', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      }),
    ]);
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    const createdTaskJson = JSON.stringify(fakes.createTask.mock.calls);
    expect(createdTaskJson).toContain('Weekly sync');
    expect(createdTaskJson).toContain('Team review');
    expect(createdTaskJson).toContain('2026-12-17T02:05:00Z');
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-3',
        outcome: 'calendarInvitationConflictTaskCreated',
      },
    ]);
  });

  it('leaves an invitation unprocessed when creating its conflict task fails', async () => {
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => [
        {
          title: 'Team review',
          startIso: '2026-12-17T02:05:00Z',
          endIso: '2026-12-17T02:20:00Z',
        },
      ]),
      createTask: jest.fn(async () => {
        throw new Error('task creation unavailable');
      }),
    });
    const result = await run(fakes, [
      message('invitation-task-failed', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      }),
    ]);

    expect([...fakes.processed]).toEqual([]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-task-failed',
        outcome: 'failed',
        reason: 'task creation unavailable',
      },
    ]);
  });

  it('leaves an invitation unprocessed when recording its conflict fails', async () => {
    const openTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/1',
      title: 'Weekly sync',
    };
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => [
        {
          title: 'Team review',
          startIso: '2026-12-17T02:05:00Z',
          endIso: '2026-12-17T02:20:00Z',
        },
      ]),
      search: jest.fn(async () => [openTask]),
      comment: jest.fn(async () => {
        throw new Error('conflict comment unavailable');
      }),
    });
    const result = await run(fakes, [
      message('invitation-comment-failed', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      }),
    ]);

    expect([...fakes.processed]).toEqual([]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-comment-failed',
        outcome: 'failed',
        reason: 'conflict comment unavailable',
      },
    ]);
  });

  it('does not mark an invitation processed when checking the owner calendar fails', async () => {
    const fakes = fakesWith({
      ownerCalendarRepository: jest.fn(async () => {
        throw new Error('calendar unavailable');
      }),
    });
    const result = await run(fakes, [
      message('invitation-calendar-failed', {
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      }),
    ]);

    expect([...fakes.processed]).toEqual([]);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:invitation-calendar-failed',
        outcome: 'failed',
        reason: 'calendar unavailable',
      },
    ]);
  });

  it.each([
    {
      name: 'without an owner calendar repository',
      fakes: fakesWith(),
      subject:
        'Invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
    },
    {
      name: 'with a new invitation subject',
      fakes: fakesWith(),
      subject:
        'New invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
    },
    {
      name: 'with an updated invitation subject',
      fakes: fakesWith(),
      subject:
        'Updated invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
    },
    {
      name: 'with a canceled event subject',
      fakes: fakesWith(),
      subject:
        'Canceled event: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
    },
    {
      name: 'with an unparseable invitation time',
      fakes: fakesWith({ ownerCalendarRepository: jest.fn(async () => []) }),
      subject: 'Invitation: Weekly sync @ not a calendar time',
    },
  ])(
    'marks the invitation as unavailable $name',
    async ({ fakes, subject, name }) => {
      const messageId = `unavailable-${name}`;
      const result = await run(fakes, [
        message(messageId, {
          senderAddress: 'notifier@calendar.google.com',
          subject,
        }),
      ]);
      expect(fakes.triage).not.toHaveBeenCalled();
      expect(fakes.comment).not.toHaveBeenCalled();
      expect(fakes.createTask).not.toHaveBeenCalled();
      expect([...fakes.processed]).toEqual([]);
      expect(result.outcomes).toEqual([
        {
          messageKey: `gmail:${messageId}`,
          outcome: 'calendarInvitationCheckUnavailable',
        },
      ]);
    },
  );

  it('keeps an ordinary Gmail message in triage without checking the calendar', async () => {
    const ownerCalendarRepository = jest.fn(async () => []);
    const fakes = fakesWith({ ownerCalendarRepository });
    const result = await run(fakes, [
      message('ordinary-1', {
        senderAddress: 'someone@example.com',
        subject: 'Weekly sync',
      }),
    ]);
    expect(ownerCalendarRepository).not.toHaveBeenCalled();
    expect(fakes.triage).toHaveBeenCalled();
    expect(result.outcomes[0]?.outcome).toBe('unjudged');
  });
});

describe('ProcessInboundMessagesUseCase batching limits', () => {
  it('splits many unmatched messages into batches of at most 3 per model call', async () => {
    const fakes = fakesWith();
    const messages = Array.from({ length: 7 }, (_unused, index) =>
      message(`b${index}`),
    );
    const result = await run(fakes, messages);
    const prompts = fakes.triage.mock.calls.map((_call, index) =>
      triagePromptAt(fakes.triage, index),
    );
    expect(
      prompts.filter(
        (prompt) =>
          !prompt.startsWith('Your previous reply could not be parsed.'),
      ),
    ).toHaveLength(3);
    expect(
      prompts.filter((prompt) =>
        prompt.startsWith('Your previous reply could not be parsed.'),
      ),
    ).toHaveLength(3);
    expect(fakes.triage).toHaveBeenCalledTimes(6);
    expect(
      result.outcomes.filter((o) => o.outcome === 'unjudged'),
    ).toHaveLength(7);
  });

  it('shows the model at most 10 candidate tasks for one message', async () => {
    const senderTasks = Array.from({ length: 25 }, (_unused, index) => ({
      issueUrl: `https://github.com/o/r/issues/${index + 100}`,
      title: `Task ${index}`,
    }));
    const prompts: string[] = [];
    const fakes = fakesWith({
      search: jest.fn(async (_repo: string, text: string) =>
        text === 'sender@example.com' ? senderTasks : [],
      ),
      triage: jest.fn(async (input: { prompt: string }) => {
        prompts.push(input.prompt);
        return {
          rawText: '{"judgements":[]}',
          inputTokens: 1,
          outputTokens: 1,
        };
      }),
    });
    await run(fakes, [message('m1')]);
    const candidateLines = prompts[0]
      .split('\n')
      .filter((line) => line.startsWith('  - https://'));
    expect(candidateLines).toHaveLength(10);
  });

  it('keeps one new task for a same-matter pair that straddles a batch boundary', async () => {
    const triageCalls: string[] = [];
    const fakes = fakesWith({
      triage: jest.fn(async (input: { prompt: string }) => {
        triageCalls.push(input.prompt);
        const ids = [...input.prompt.matchAll(/messageId: (\S+)/g)].map(
          (match) => match[1],
        );
        return {
          rawText: JSON.stringify({
            judgements: ids.map((messageId) => ({
              messageId,
              category: 'action',
              candidateIssueUrl: 'new',
            })),
          }),
          inputTokens: 1,
          outputTokens: 1,
        };
      }),
    });
    const sameMatter = {
      conversationId: 'same-matter',
      senderAddress: 'same@example.com',
    };
    const messages = [
      message('s0', sameMatter),
      message('o1'),
      message('o2'),
      message('o3'),
      message('o4'),
      message('s5', sameMatter),
    ];
    const result = await run(fakes, messages);
    expect(triageCalls).toHaveLength(2);
    // s0 and the four other distinct matters each create one task; s5 joins s0's task.
    expect(fakes.createTask).toHaveBeenCalledTimes(5);
    expect(fakes.comment).toHaveBeenCalledWith(
      'https://github.com/o/r/issues/9',
      expect.any(String),
    );
    expect(result.outcomes).toContainEqual({
      messageKey: 'gmail:s5',
      outcome: 'actionOnExistingTask',
      issueUrl: 'https://github.com/o/r/issues/9',
    });
  });
});

describe('ProcessInboundMessagesUseCase search rate limit', () => {
  it('reports a search rate limit as its own outcome with the reset time, not as a failure, and leaves the message unprocessed', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => {
        throw new InboundSearchRateLimitError(
          'gh search failed with exit code 1: gh: API rate limit exceeded (HTTP 403)',
          1765767600,
        );
      }),
    });
    const result = await run(fakes, [message('m1')]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'searchRateLimited',
        reason:
          'gh search failed with exit code 1: gh: API rate limit exceeded (HTTP 403)',
        resetAtEpochSeconds: 1765767600,
      },
    ]);
    expect(fakes.markProcessed).not.toHaveBeenCalled();
    expect(fakes.triage).not.toHaveBeenCalled();
  });

  it('still reports other search errors as failed', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => {
        throw new Error('gh search failed with exit code 1: boom');
      }),
    });
    const result = await run(fakes, [message('m1')]);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:m1',
        outcome: 'failed',
        reason: 'gh search failed with exit code 1: boom',
      },
    ]);
  });
});

describe('ProcessInboundMessagesUseCase action rate limit', () => {
  const wrapperRefusal =
    "gh comment failed with exit code 1: gh wrapper: GitHub REST core quota for the owner account has 611 left (< 1000 reserved for the owner's console); refusing until 2026-12-17T02:30:21Z. Wait until then.";
  const resetAtEpochSeconds = Date.parse('2026-12-17T02:30:21Z') / 1000;

  it.each([
    { name: 'comment posting', failure: 'comment' },
    { name: 'issue creation', failure: 'create' },
  ])(
    'reports a judged $name quota refusal as a rate limit and leaves the message unprocessed',
    async ({ failure }) => {
      const fakes = fakesWith({
        triage: jest.fn(async () => ({
          rawText: JSON.stringify({
            judgements: [
              { messageId: 'm1', category: 'action', candidateIssueUrl: 'new' },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        })),
        ...(failure === 'comment'
          ? {
              recordingSearch: jest.fn(async () => [taskA]),
              comment: jest.fn(async () => {
                throw new InboundSearchRateLimitError(
                  wrapperRefusal,
                  resetAtEpochSeconds,
                );
              }),
            }
          : {
              createTask: jest.fn(async () => {
                throw new InboundSearchRateLimitError(
                  wrapperRefusal,
                  resetAtEpochSeconds,
                );
              }),
            }),
      });
      const result = await run(fakes, [message('m1')]);
      expect(result.outcomes).toEqual([
        {
          messageKey: 'gmail:m1',
          outcome: 'searchRateLimited',
          reason: wrapperRefusal,
          resetAtEpochSeconds,
        },
      ]);
      expect(fakes.markProcessed).not.toHaveBeenCalled();
    },
  );

  it('reports a plain comment failure as failed', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [taskA]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'm1',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
      comment: jest.fn(async () => {
        throw new Error('comment failed');
      }),
    });
    const result = await run(fakes, [message('m1')]);
    expect(result.outcomes).toEqual([
      { messageKey: 'gmail:m1', outcome: 'failed', reason: 'comment failed' },
    ]);
    expect(fakes.markProcessed).not.toHaveBeenCalled();
  });
});

describe('ProcessInboundMessagesUseCase sent-record lookup failures', () => {
  it.each([
    {
      name: 'the sent-message lookup of the thread',
      overrides: {
        sentMessagesOfThread: jest.fn(async () => {
          throw new Error('thread read failed');
        }),
      },
      reason: 'thread read failed',
    },
    {
      name: 'the sent-record task search',
      overrides: {
        sentMessageSearch: jest.fn(async () => {
          throw new Error('sent search failed');
        }),
        sentMessagesOfThread: jest.fn(async () => [
          { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
        ]),
      },
      reason: 'sent search failed',
    },
  ])(
    'marks the message failed and leaves it unprocessed when $name rejects',
    async ({ overrides, reason }) => {
      const fakes = fakesWith({
        recordingSearch: jest.fn(async () => [taskA]),
        ...overrides,
        triage: jest.fn(async () => ({
          rawText: JSON.stringify({
            judgements: [
              {
                messageId: 'm1',
                category: 'action',
                candidateIssueUrl: taskA.issueUrl,
              },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        })),
      });

      const result = await run(fakes, [message('m1')]);

      expect(result.outcomes).toContainEqual(
        expect.objectContaining({ messageKey: 'gmail:m1', outcome: 'failed' }),
      );
      expect(JSON.stringify(result.outcomes)).toContain(reason);
      expect([...fakes.processed]).not.toContain('gmail:m1');
    },
  );
});
