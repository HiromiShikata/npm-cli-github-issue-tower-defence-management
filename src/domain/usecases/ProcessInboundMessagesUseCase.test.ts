import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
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
import { withDistinctiveNameExtraction } from './inboundTriageTestHelper';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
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
  threadIdOfRfcMessageId: jest.Mock;
  taskRecordsConversation: jest.Mock;
  comment: jest.Mock;
  createTask: jest.Mock;
  findTaskByExactTitleUpdatedSince: jest.Mock;
  processed: Set<string>;
  markProcessed: jest.Mock;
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
    threadIdOfRfcMessageId: jest.fn(async () => null),
    taskRecordsConversation: jest.fn(async () => true),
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
  const triageRepository: InboundTriageRepository = {
    runTriage: withDistinctiveNameExtraction(fakes.triage),
  };
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksRecordingConversation: fakes.recordingSearch,
    searchOpenTasksMentioningSentMessages: fakes.sentMessageSearch,
    taskRecordsConversation: fakes.taskRecordsConversation,
    findTaskByExactTitleUpdatedSince: fakes.findTaskByExactTitleUpdatedSince,
    commentOnTask: fakes.comment,
    createTask: fakes.createTask,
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
    threadIdOfRfcMessageId: fakes.threadIdOfRfcMessageId,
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
  it('searches the conversation and the extra term, and merges the matches under the cap without a sender-address match', async () => {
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
      search: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => {
          searchedTerms.push(text);
          const results: Record<string, CandidateTask[]> = {
            'sender@example.com': [taskB],
            'Taro Sample': [taskD],
          };
          return results[text] ?? [];
        },
      ),
    });
    await run(fakes, [
      message('m1', {
        channel: 'chat',
        conversationId: 'spaces/space-1/threads/thread-m1',
        senderDisplayName: 'Taro Sample',
      }),
    ]);
    expect(recordingSearch).toHaveBeenCalledWith(
      project,
      'spaces/space-1/threads/thread-m1',
    );
    expect(searchedTerms).toEqual(['Taro Sample']);
    const candidateUrls = triagePromptAt(fakes.triage, 0)
      .split('\n')
      .filter((line) => line.startsWith('  - https://'))
      .map((line) => line.trim().split(' ')[1]);
    expect(candidateUrls).toEqual([
      taskA.issueUrl,
      taskC.issueUrl,
      taskD.issueUrl,
    ]);
  });

  it('keeps a chat counterparty-term match only when it records the space conversation', async () => {
    const searchTerm = 'Example Service';
    const subject = '[Example Service] Filing completed';
    const matchedTask: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/40',
      title: 'Matched task',
    };
    const results = [
      { recordsConversation: false, expectedCandidate: false },
      { recordsConversation: true, expectedCandidate: true },
    ];

    for (const { recordsConversation, expectedCandidate } of results) {
      const fakes = fakesWith({
        search: jest.fn(
          async (
            _repository: { taskRepository: string; projectUrl: string },
            term: string,
          ) => (term === searchTerm ? [matchedTask] : []),
        ),
        taskRecordsConversation: jest.fn(async () => recordsConversation),
      });

      await run(fakes, [
        message('m1', {
          channel: 'chat',
          conversationId: 'spaces/space-1/threads/thread-m1',
          subject,
        }),
      ]);

      expect(fakes.taskRecordsConversation).toHaveBeenCalledWith(
        matchedTask,
        'spaces/space-1',
      );
      const candidateUrls = triagePromptAt(fakes.triage, 0)
        .split('\n')
        .filter((line) => line.startsWith('  - https://'))
        .map((line) => line.trim().split(' ')[1]);
      expect(candidateUrls.includes(matchedTask.issueUrl)).toBe(
        expectedCandidate,
      );
    }
  });

  it('searches the counterparty term, keeps its candidates, and does not list a sender-only match', async () => {
    const senderAddress = message('m1').senderAddress;
    const counterpartyTask: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/30',
      title: 'Example Service follow-up',
      body: 'Goal: Example Service filing follow-up',
    };
    const senderTask: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/31',
      title: 'Sender follow-up',
    };
    const fakes = fakesWith({
      search: jest.fn(
        async (
          _repository: { taskRepository: string; projectUrl: string },
          term: string,
        ) => {
          if (term === 'Example Service') return [counterpartyTask];
          if (term === senderAddress) return [senderTask];
          return [];
        },
      ),
    });

    await run(fakes, [
      message('m1', { subject: '[Example Service] Filing completed' }),
    ]);

    expect(fakes.search).toHaveBeenCalledWith(project, 'Example Service');
    const triagePrompt = triagePromptAt(fakes.triage, 0);
    expect(triagePrompt).toContain(counterpartyTask.issueUrl);
    expect(triagePrompt).not.toContain(senderTask.issueUrl);
  });

  it('searches the organisation in parentheses after the honorific, keeps the waiting task, and does not list a sender-only match', async () => {
    const senderAddress = message('m1').senderAddress;
    const waitingTask: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/32',
      title: '株式会社サンプル商事 山田様と秘密保持契約を結ぶ',
    };
    const senderTask: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/33',
      title: 'Sender follow-up',
    };
    const fakes = fakesWith({
      search: jest.fn(
        async (
          _repository: { taskRepository: string; projectUrl: string },
          term: string,
        ) => {
          if (term === '株式会社サンプル商事') return [waitingTask];
          if (term === senderAddress) return [senderTask];
          return [];
        },
      ),
    });

    await run(fakes, [
      message('m1', {
        subject:
          '山田太郎様（株式会社サンプル商事）から「秘密保持契約書」の確認依頼が届いています',
      }),
    ]);

    expect(fakes.search).toHaveBeenCalledWith(project, '株式会社サンプル商事');
    const triagePrompt = triagePromptAt(fakes.triage, 0);
    expect(triagePrompt).toContain(waitingTask.issueUrl);
    expect(triagePrompt).not.toContain(senderTask.issueUrl);
  });

  it('does not search a counterparty term or the sender address when the subject has no usable prefix', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => []),
    });

    await run(fakes, [message('m1', { subject: 'Filing completed' })]);

    expect(fakes.search).not.toHaveBeenCalled();
  });

  it('reports a counterparty term search failure like the existing search failure path', async () => {
    const subject = '[Example Service] Filing completed';
    const fakes = fakesWith({
      search: jest.fn(
        async (
          _repository: { taskRepository: string; projectUrl: string },
          term: string,
        ) => {
          if (term === 'Example Service') throw new Error('search failed');
          return [];
        },
      ),
    });

    const result = await run(fakes, [message('m1', { subject })]);

    expect(result.outcomes).toEqual([
      { messageKey: 'gmail:m1', outcome: 'failed', reason: 'search failed' },
    ]);
    expect(fakes.markProcessed).not.toHaveBeenCalled();
  });

  it('lists the tasks that hold a sent record of the thread and does not list a sender-only match', async () => {
    const sentRecordTask: CandidateTask = {
      issueUrl: 'https://github.com/o/r/issues/21',
      title: 'Sent record',
    };
    const fakes = fakesWith({
      sentMessageSearch: jest.fn(async () => [sentRecordTask]),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
      ]),
      search: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => (text === 'sender@example.com' ? [taskB] : []),
      ),
    });
    await run(fakes, [message('m1')]);
    const candidateUrls = triagePromptAt(fakes.triage, 0)
      .split('\n')
      .filter((line) => line.startsWith('  - https://'))
      .map((line) => line.trim().split(' ')[1]);
    expect(candidateUrls).toEqual([sentRecordTask.issueUrl]);
  });

  it('lists no candidate for a sender-address match even when the candidate limit has room', async () => {
    const senderTasks: CandidateTask[] = Array.from(
      { length: 12 },
      (_, index) => ({
        issueUrl: `https://github.com/o/r/issues/${100 + index}`,
        title: `S${index}`,
      }),
    );
    const fakes = fakesWith({
      search: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => (text === 'sender@example.com' ? senderTasks : []),
      ),
    });
    await run(fakes, [message('m1')]);
    const candidateLines = triagePromptAt(fakes.triage, 0)
      .split('\n')
      .filter((line) => line.startsWith('  - https://'));
    expect(candidateLines).toHaveLength(0);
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
          sentRecordFanout: true,
        },
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: sentRecordTasks[2].issueUrl,
          createdTask: false,
          sentRecordFanout: true,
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
        sentRecordFanout: true,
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
        sentRecordFanout: true,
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

    expect(fakes.sentMessageSearch).toHaveBeenCalledWith(project, sentIds);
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
      message('m1', { conversationId: '', body: 'body m1' }),
      message('m2', { conversationId: '', body: 'body m2' }),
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
      search: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => (text === 'thread-m1' ? [taskA] : []),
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
        recordingSearch: jest.fn(
          async (
            _repo: { taskRepository: string; projectUrl: string },
            text: string,
          ) => (text === 'thread-m1' ? [taskA] : []),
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
      recordingSearch: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => (text === 'thread-m1' ? [taskA] : []),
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

    expect(fakes.sentMessageSearch).toHaveBeenCalledWith(project, [
      { sentMessageId: 'S1', sentAtIso: '2026-12-13T00:00:00Z' },
    ]);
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
          sentRecordFanout: true,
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

    expect(fakes.sentMessageSearch).toHaveBeenCalledWith(project, [
      {
        sentMessageId: 'a1b2c3d4e5f60001',
        sentAtIso: '2026-12-20T00:00:00Z',
      },
    ]);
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
          sentRecordFanout: true,
        },
        {
          messageKey: 'gmail:m1',
          outcome: 'threadMatchedWoken',
          issueUrl: sentRecordTasks[2].issueUrl,
          createdTask: false,
          sentRecordFanout: true,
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
      search: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => (text === 'sender@example.com' ? [taskA] : []),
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
    expect(sentMessageSearch).toHaveBeenCalledWith(project, [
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
      recordingSearch: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => (text === 'thread-m1' ? [taskA] : []),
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
      recordingSearch: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => (text === 'thread-m1' ? [taskA] : []),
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

  it('excludes calendar notifications before triage while processing plain messages', async () => {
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
    expect(searchedTexts).not.toContain('sender@example.com');
    expect([...fakes.processed]).toEqual(['gmail:calendar-1']);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-1',
        outcome: 'calendarNotificationExcluded',
      },
      {
        messageKey: 'gmail:plain-1',
        outcome: 'unjudged',
        reason: 'triage returned no judgement for this message',
      },
    ]);
  });

  it('excludes the production Google Calendar invitation before triage', async () => {
    const fakes = fakesWith();
    const result = await run(fakes, [
      message('calendar-production-1', {
        senderAddress: 'organizer@example.com',
        subject:
          'Invitation: Weekly team sync @ Weekly from 3:30pm to 4pm on weekdays from Mon 4 Jan 2027 to Wed 31 Mar 2027 (GMT+9) (Calendar Owner)',
      }),
    ]);
    expect(fakes.triage).not.toHaveBeenCalled();
    expect(fakes.search).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect([...fakes.processed]).toEqual(['gmail:calendar-production-1']);
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:calendar-production-1',
        outcome: 'calendarNotificationExcluded',
      },
    ]);
  });

  it.each([
    {
      name: 'accepted reply from the guest address',
      senderAddress: 'guest@example.com',
      subject:
        'Accepted: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
    },
    {
      name: 'declined reply from another sender domain',
      senderAddress: 'guest@another.example.net',
      subject:
        'Declined: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+5:30) (Calendar Owner)',
    },
    {
      name: 'tentatively accepted reply with a negative offset',
      senderAddress: 'guest@example.com',
      subject:
        'Tentatively accepted: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT-8) (Calendar Owner)',
    },
    {
      name: '承諾 reply with a Japanese calendar event shape',
      senderAddress: 'guest@example.com',
      subject:
        '承諾: Sample meeting - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Calendar Owner)',
    },
  ])(
    'excludes the $name before triage and marks it processed',
    async ({ senderAddress, subject }) => {
      const fakes = fakesWith();
      const result = await run(fakes, [
        message('calendar-rsvp-1', { senderAddress, subject }),
      ]);
      expect(fakes.triage).not.toHaveBeenCalled();
      expect(fakes.search).not.toHaveBeenCalled();
      expect([...fakes.processed]).toEqual(['gmail:calendar-rsvp-1']);
      expect(result.outcomes).toEqual([
        {
          messageKey: 'gmail:calendar-rsvp-1',
          outcome: 'calendarNotificationExcluded',
        },
      ]);
    },
  );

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
      recordingSearch: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => (text === 'thread-m1' ? [taskA] : [taskB]),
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
      search: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => (text === '09012345678' ? [taskB] : []),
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
    const result = await run(fakes, [
      message('m1', { subject: 'SMS 090-1234-5678' }),
      message('m2'),
    ]);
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

  it('AC1 excludes free-text candidates for a Gmail delivery-failure notice', async () => {
    const fakes = fakesWith({
      search: jest.fn(async () => [taskB]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'bounce-1',
              category: 'action',
              candidateIssueUrl: taskB.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await run(fakes, [
      message('bounce-1', {
        senderAddress: 'mailer-daemon@googlemail.com',
        subject: 'Delivery Status Notification (Failure)',
        body: '550 5.1.1 The email account does not exist',
      }),
    ]);

    expect(triagePromptAt(fakes.triage, 0)).not.toContain(taskB.issueUrl);
    expect(fakes.comment).not.toHaveBeenCalledWith(
      taskB.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          outcome: 'actionOnExistingTask',
          issueUrl: taskB.issueUrl,
        }),
      ]),
    );
  });

  it('AC2 routes a Gmail delivery-failure notice to its recorded conversation task', async () => {
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [taskA]),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'bounce-2',
              category: 'action',
              candidateIssueUrl: taskA.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await run(fakes, [
      message('bounce-2', {
        senderAddress: 'mailer-daemon@googlemail.com',
        subject: 'Delivery Status Notification (Failure)',
      }),
    ]);

    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:bounce-2',
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
        createdTask: false,
      },
    ]);
    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.any(String),
    );
    expect(fakes.comment).not.toHaveBeenCalledWith(
      taskB.issueUrl,
      expect.any(String),
    );
  });

  it('AC3 ignores a triage task URL that is not a candidate for an unmatched bounce', async () => {
    const fakes = fakesWith({
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'bounce-3',
              category: 'action',
              candidateIssueUrl: taskB.issueUrl,
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await run(fakes, [
      message('bounce-3', {
        senderAddress: 'postmaster@example.com',
        subject: 'Delivery Status Notification (Failure)',
      }),
    ]);

    expect(fakes.comment).not.toHaveBeenCalledWith(
      taskB.issueUrl,
      expect.any(String),
    );
    expect(result.outcomes).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          outcome: 'actionOnExistingTask',
          issueUrl: taskB.issueUrl,
        }),
      ]),
    );
  });

  it('AC4 does not list a sender-address-only candidate for a normal Gmail sender', async () => {
    const fakes = fakesWith({
      search: jest.fn(
        async (
          _repository: { taskRepository: string; projectUrl: string },
          term: string,
        ) => (term === 'sender@example.com' ? [taskB] : []),
      ),
      triage: jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'normal-1',
              category: 'action',
              candidateIssueUrl: 'new',
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    });

    const result = await run(fakes, [message('normal-1')]);

    expect(fakes.search).not.toHaveBeenCalledWith(
      project,
      'sender@example.com',
    );
    expect(triagePromptAt(fakes.triage, 0)).not.toContain(taskB.issueUrl);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([
      {
        messageKey: 'gmail:normal-1',
        outcome: 'taskCreated',
        issueUrl: 'https://github.com/o/r/issues/9',
      },
    ]);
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

  it('retries one unjudged message once before recording it as unjudged', async () => {
    const triage = jest.fn(async () => ({
      rawText: '{"judgements":[]}',
      inputTokens: 1,
      outputTokens: 1,
    }));
    const fakes = fakesWith({ triage });

    const result = await run(fakes, [message('m1')]);

    expect(triage).toHaveBeenCalledTimes(2);
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(fakes.processed).toEqual(new Set());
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
      recordingSearch: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => {
          if (text === 'thread-m1') throw new Error('search rate limited');
          return [];
        },
      ),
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
  it('matches a root sent message id when no separate thread id was recorded', async () => {
    const fakes = fakesWith({
      sentMessageSearch: jest.fn(async () => [taskA]),
      sentMessagesOfThread: jest.fn(async () => [
        { sentMessageId: 'thread-001', sentAtIso: '2026-12-13T00:00:00Z' },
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

    const result = await run(fakes, [
      message('m1', { conversationId: 'thread-001' }),
    ]);

    expect(fakes.comment).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.any(String),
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
      search: jest.fn(
        async (
          _repo: { taskRepository: string; projectUrl: string },
          text: string,
        ) => (text === '09012345678' ? senderTasks : []),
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
    await run(fakes, [message('m1', { subject: 'SMS 090-1234-5678' })]);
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
      message('o1', { body: 'body o1' }),
      message('o2', { body: 'body o2' }),
      message('o3', { body: 'body o3' }),
      message('o4', { body: 'body o4' }),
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
    const result = await run(fakes, [
      message('m1', { subject: 'SMS 090-1234-5678' }),
    ]);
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
    const result = await run(fakes, [
      message('m1', { subject: 'SMS 090-1234-5678' }),
    ]);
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
      recordingSearch: jest.fn(async () => [taskA]),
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
