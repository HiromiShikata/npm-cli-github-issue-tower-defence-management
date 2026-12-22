import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTriageRunResult } from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'o/r',
  criteriaFilePath: '/criteria',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
};

const message = (
  messageId: string,
  receivedAtIso: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage & { receivedAtIso: string } => ({
  messageId,
  channel: 'gmail',
  conversationId: `thread-${messageId}`,
  senderAddress: 'sender@example.com',
  sentAtIso: receivedAtIso,
  receivedAtIso,
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
  ...overrides,
});

const candidate = (issueNumber: number, title: string): CandidateTask => ({
  issueUrl: `https://github.com/o/r/issues/${issueNumber}`,
  title,
});

const activity = (issueNumber: number, at: string, host: string) => ({
  at,
  issueUrl: `https://github.com/o/r/issues/${issueNumber}`,
  host,
});

type ActivityRead = {
  records: ReturnType<typeof activity>[];
  problems: string[];
};

type TriageInput = { model: string; prompt: string };

type Fakes = {
  triage: jest.Mock<Promise<InboundTriageRunResult>, [TriageInput]>;
  search: jest.Mock;
  recordingSearch: jest.Mock;
  sentMessageSearch: jest.Mock;
  processed: Set<string>;
  markProcessed: jest.Mock;
  readActivity: jest.Mock<Promise<ActivityRead>>;
  readOpenIssueTitle: jest.Mock<Promise<string | null>>;
  errorSink: jest.Mock<void, [unknown]>;
};

const fakesWith = (overrides: Partial<Fakes> = {}): Fakes => ({
  triage: jest.fn<Promise<InboundTriageRunResult>, [TriageInput]>(async () => ({
    rawText: '{"judgements":[]}',
    inputTokens: 1,
    outputTokens: 1,
  })),
  search: jest.fn(async () => []),
  recordingSearch: jest.fn(async () => []),
  sentMessageSearch: jest.fn(async () => []),
  processed: new Set<string>(),
  markProcessed: jest.fn(async () => undefined),
  readActivity: jest.fn(async () => ({ records: [], problems: [] })),
  readOpenIssueTitle: jest.fn(async () => null),
  errorSink: jest.fn<void, [unknown]>(),
  ...overrides,
});

const useCaseWith = (fakes: Fakes, ownDomains: readonly string[] = []) =>
  new ProcessInboundMessagesUseCase({
    triageRepository: { runTriage: fakes.triage },
    taskRepository: {
      searchOpenTasksMentioning: fakes.search,
      searchOpenTasksRecordingConversation: fakes.recordingSearch,
      searchOpenTasksMentioningSentMessages: fakes.sentMessageSearch,
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(async () => undefined),
      createTask: jest.fn(async () => candidate(99, 'new')),
    },
    processedStateRepository: {
      isProcessed: jest.fn(async () => false),
      markProcessed: fakes.markProcessed,
    },
    activityRepository: {
      readActivity: fakes.readActivity,
    },
    issueRepository: {
      readOpenIssueTitle: fakes.readOpenIssueTitle,
    },
    activityOwnDomains: ownDomains,
    errorSink: fakes.errorSink,
  });

const run = (
  fakes: Fakes,
  messages: (InboundMessage & { receivedAtIso: string })[],
  ownDomains: readonly string[] = [],
) =>
  useCaseWith(fakes, ownDomains).execute({
    project,
    triageModel: 'model',
    criteriaText: 'criteria',
    messages,
    reserveNewTask: () => true,
  });

const promptOf = (fakes: Fakes, callIndex = 0): string =>
  fakes.triage.mock.calls[callIndex][0].prompt;

const candidateLinesOf = (prompt: string): string[] =>
  prompt.split('\n').filter((line) => line.startsWith('  - https://'));

const candidateUrlsOf = (prompt: string): string[] =>
  candidateLinesOf(prompt).map((line) => line.trim().split(' ')[1]);

describe('ProcessInboundMessagesUseCase activity dependencies', () => {
  it('does not call activity ports when the activity repository is unset', async () => {
    const activityRepository = { readActivity: jest.fn() };
    const issueRepository = { readOpenIssueTitle: jest.fn() };
    const useCase = new ProcessInboundMessagesUseCase({
      triageRepository: { runTriage: jest.fn() },
      taskRepository: {
        searchOpenTasksMentioning: jest.fn(),
        searchOpenTasksRecordingConversation: jest.fn(),
        findTaskByExactTitleUpdatedSince: jest.fn(),
        commentOnTask: jest.fn(),
        createTask: jest.fn(),
      },
      processedStateRepository: {
        isProcessed: jest.fn().mockResolvedValue(false),
        markProcessed: jest.fn(),
      },
      activityRepository: undefined,
      issueRepository: undefined,
    });
    await expect(
      useCase.execute({
        project,
        triageModel: 'model',
        criteriaText: 'criteria',
        messages: [],
        reserveNewTask: () => true,
      }),
    ).resolves.toEqual({ outcomes: [], triageUsages: [] });
    expect(activityRepository.readActivity).not.toHaveBeenCalled();
    expect(issueRepository.readOpenIssueTitle).not.toHaveBeenCalled();
  });

  it('reads one activity window spanning every message', async () => {
    const fakes = fakesWith();
    await run(fakes, [
      message('first', '2026-12-13T00:00:00Z'),
      message('last', '2026-12-13T01:00:00Z'),
    ]);
    expect(fakes.readActivity).toHaveBeenCalledTimes(1);
    expect(fakes.readActivity).toHaveBeenCalledWith({
      sinceIso: '2026-12-12T23:30:00.000Z',
      untilIso: '2026-12-13T01:00:00.000Z',
    });
  });

  it('adds an open activity candidate only to messages whose window contains its record', async () => {
    const fakes = fakesWith({
      readActivity: jest.fn(async () => ({
        records: [
          activity(1, '2026-12-13T00:30:00Z', 'build.example.net'),
          activity(2, '2026-12-13T00:30:01Z', 'outside.example.net'),
        ],
        problems: [],
      })),
      readOpenIssueTitle: jest.fn(async (issueUrl: string) =>
        issueUrl.endsWith('/1') ? 'Active task' : 'Outside task',
      ),
    });
    await run(fakes, [message('m1', '2026-12-13T00:30:00Z')]);
    const prompt = promptOf(fakes);
    expect(prompt).toContain(
      'https://github.com/o/r/issues/1 Active task | activity: build.example.net',
    );
    expect(prompt).not.toContain('https://github.com/o/r/issues/2');
  });

  it('reports activity command problems and keeps good records as candidates', async () => {
    const fakes = fakesWith({
      readActivity: jest.fn(async () => ({
        records: [activity(1, '2026-12-13T00:00:00Z', 'build.example.net')],
        problems: ['line 2 is invalid'],
      })),
      readOpenIssueTitle: jest.fn(async () => 'Good task'),
    });
    await run(fakes, [message('m1', '2026-12-13T00:00:00Z')]);
    expect(fakes.errorSink).toHaveBeenCalledWith(expect.any(Error));
    expect(fakes.errorSink.mock.calls[0][0]).toEqual(
      expect.objectContaining({ message: 'line 2 is invalid' }),
    );
    expect(promptOf(fakes)).toContain(
      'https://github.com/o/r/issues/1 Good task | activity: build.example.net',
    );
  });

  it.each([
    {
      name: 'a closed issue',
      readOpenIssueTitle: jest.fn(async () => null),
      expectedError: false,
    },
    {
      name: 'a failed issue lookup',
      readOpenIssueTitle: jest.fn(async () => {
        throw new Error('issue lookup failed');
      }),
      expectedError: true,
    },
  ])(
    'excludes $name while still triaging the message',
    async ({ readOpenIssueTitle, expectedError }) => {
      const fakes = fakesWith({
        triage: jest.fn<Promise<InboundTriageRunResult>, [TriageInput]>(
          async () => ({
            rawText:
              '{"judgements":[{"messageId":"m1","category":"ignore","candidateIssueUrl":null}]}',
            inputTokens: 1,
            outputTokens: 1,
          }),
        ),
        readActivity: jest.fn(async () => ({
          records: [activity(1, '2026-12-13T00:00:00Z', 'build.example.net')],
          problems: [],
        })),
        readOpenIssueTitle,
      });
      await run(fakes, [message('m1', '2026-12-13T00:00:00Z')]);
      expect(fakes.triage).toHaveBeenCalledTimes(1);
      expect(promptOf(fakes)).not.toContain('https://github.com/o/r/issues/1');
      expect(fakes.errorSink).toHaveBeenCalledTimes(expectedError ? 1 : 0);
    },
  );

  it('merges connected activity candidates first and deduplicates a thread candidate with activity', async () => {
    const threadTask = candidate(1, 'Thread task');
    const otherTask = candidate(2, 'Other task');
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [threadTask]),
      search: jest.fn(async () => [otherTask]),
      readActivity: jest.fn(async () => ({
        records: [
          activity(1, '2026-12-13T00:00:00Z', 'app.customer.co.jp'),
          activity(3, '2026-12-12T23:59:00Z', 'build.example.net'),
        ],
        problems: [],
      })),
      readOpenIssueTitle: jest.fn(async (issueUrl: string) =>
        issueUrl.endsWith('/1') ? 'Thread task' : 'Activity task',
      ),
    });
    await run(fakes, [
      message('m1', '2026-12-13T00:00:00Z', {
        senderAddress: 'sender@customer.co.jp',
      }),
    ]);
    expect(candidateUrlsOf(promptOf(fakes))).toEqual([
      'https://github.com/o/r/issues/1',
      'https://github.com/o/r/issues/3',
    ]);
    expect(candidateLinesOf(promptOf(fakes))[0]).toContain(
      "| activity: app.customer.co.jp; connected to the sender's domain",
    );
  });

  it.each([
    {
      name: 'an unconnected thread candidate before a connected activity candidate',
      threadCandidates: [candidate(10, 'Thread task')],
      records: [
        activity(10, '2026-12-13T00:00:00Z', 'build.example.net'),
        activity(11, '2026-12-13T00:01:00Z', 'app.customer.co.jp'),
      ],
      expectedIssueNumbers: [11, 10],
    },
    {
      name: 'an unconnected thread candidate before connected and unconnected activity candidates',
      threadCandidates: [candidate(20, 'Thread task')],
      records: [
        activity(20, '2026-12-13T00:00:00Z', 'build.example.net'),
        activity(21, '2026-12-13T00:01:00Z', 'app.customer.co.jp'),
        activity(22, '2026-12-13T00:02:00Z', 'ci.example.net'),
      ],
      expectedIssueNumbers: [21, 20, 22],
    },
    {
      name: 'connected thread and activity candidates in existing order',
      threadCandidates: [candidate(30, 'Thread task')],
      records: [
        activity(30, '2026-12-13T00:00:00Z', 'app.customer.co.jp'),
        activity(31, '2026-12-13T00:01:00Z', 'api.customer.co.jp'),
      ],
      expectedIssueNumbers: [30, 31],
    },
  ])(
    'orders $name',
    async ({ threadCandidates, records, expectedIssueNumbers }) => {
      const fakes = fakesWith({
        recordingSearch: jest.fn(async () => threadCandidates),
        readActivity: jest.fn(async () => ({ records, problems: [] })),
        readOpenIssueTitle: jest.fn(async () => 'Activity task'),
      });
      await run(fakes, [
        message('m1', '2026-12-13T00:30:00Z', {
          senderAddress: 'sender@customer.co.jp',
        }),
      ]);
      expect(candidateUrlsOf(promptOf(fakes))).toEqual(
        expectedIssueNumbers.map(
          (issueNumber) => `https://github.com/o/r/issues/${issueNumber}`,
        ),
      );
    },
  );

  it('merges activity candidates on the single-thread early return', async () => {
    const fakes = fakesWith({
      recordingSearch: jest.fn(async () => [candidate(1, 'Thread task')]),
      readActivity: jest.fn(async () => ({
        records: [activity(2, '2026-12-13T00:00:00Z', 'build.example.net')],
        problems: [],
      })),
      readOpenIssueTitle: jest.fn(async () => 'Activity task'),
    });
    await run(fakes, [message('m1', '2026-12-13T00:00:00Z')]);
    expect(candidateUrlsOf(promptOf(fakes))).toEqual([
      'https://github.com/o/r/issues/1',
      'https://github.com/o/r/issues/2',
    ]);
  });

  it('keeps activity candidates additional to the ten non-activity candidates', async () => {
    const nonActivityTasks = Array.from({ length: 10 }, (_, index) =>
      candidate(index + 10, `PROJECTA-374 Task ${index}`),
    );
    const fakes = fakesWith({
      search: jest.fn(async () => nonActivityTasks),
      readActivity: jest.fn(async () => ({
        records: [activity(1, '2026-12-13T00:00:00Z', 'build.example.net')],
        problems: [],
      })),
      readOpenIssueTitle: jest.fn(async () => 'Activity task'),
    });
    await run(fakes, [
      message('m1', '2026-12-13T00:00:00Z', {
        subject: '[PROJECTA-374] subject',
      }),
    ]);
    expect(candidateLinesOf(promptOf(fakes))).toHaveLength(11);
    expect(promptOf(fakes)).toContain(
      'https://github.com/o/r/issues/1 Activity task | activity: build.example.net',
    );
  });

  it('caps activity-only candidates at ten, keeping connected ones first', async () => {
    const records = [
      activity(1, '2026-12-13T00:01:00Z', 'build.example.net'),
      activity(2, '2026-12-13T00:02:00Z', 'app.customer.co.jp'),
      activity(3, '2026-12-13T00:03:00Z', 'api.customer.co.jp'),
      activity(4, '2026-12-13T00:04:00Z', 'build.example.net'),
      activity(5, '2026-12-13T00:05:00Z', 'build.example.net'),
      activity(6, '2026-12-13T00:06:00Z', 'build.example.net'),
      activity(7, '2026-12-13T00:07:00Z', 'build.example.net'),
      activity(8, '2026-12-13T00:08:00Z', 'build.example.net'),
      activity(9, '2026-12-13T00:09:00Z', 'build.example.net'),
      activity(10, '2026-12-13T00:10:00Z', 'build.example.net'),
      activity(11, '2026-12-13T00:11:00Z', 'build.example.net'),
    ];
    const fakes = fakesWith({
      readActivity: jest.fn(async () => ({ records, problems: [] })),
      readOpenIssueTitle: jest.fn(async () => 'Activity task'),
    });

    await run(
      fakes,
      [
        message('m1', '2026-12-13T00:11:00Z', {
          senderAddress: 'sender@customer.co.jp',
        }),
      ],
      ['customer.co.jp'],
    );

    expect(candidateLinesOf(promptOf(fakes))).toHaveLength(10);
    expect(candidateUrlsOf(promptOf(fakes))).toEqual([
      'https://github.com/o/r/issues/3',
      'https://github.com/o/r/issues/2',
      'https://github.com/o/r/issues/11',
      'https://github.com/o/r/issues/10',
      'https://github.com/o/r/issues/9',
      'https://github.com/o/r/issues/8',
      'https://github.com/o/r/issues/7',
      'https://github.com/o/r/issues/6',
      'https://github.com/o/r/issues/5',
      'https://github.com/o/r/issues/4',
    ]);
  });
});
