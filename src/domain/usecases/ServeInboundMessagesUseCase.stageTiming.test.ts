import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { CandidateTask } from '../entities/inboundMessage/InboundMessage';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import type {
  InboundTaskRepository,
  InboundTaskSearchOptions,
} from './adapter-interfaces/InboundTaskRepository';
import type { InboundStageTimingInput } from '../services/inboundMessage/inboundStageTimingLine';

const config = {
  stateFilePath: 'state.json',
  sweepIntervalMinutes: 15,
  stallThresholdMinutes: 15,
  renewalMarginMinutes: 60,
  gmail: {
    mailboxAddress: 'user@example.com',
    topicName: 'projects/example/topics/gmail',
    subscriptionName: 'projects/example/subscriptions/gmail',
    serviceAccountKeyFilePath: 'service-account.json',
    userOAuthCredentialsFilePath: 'oauth.json',
    receivedLabelNames: {
      recorded: 'recorded',
      newTask: 'new-task',
      noAction: 'no-action',
    },
  },
  chat: {
    mailboxUserName: 'users/1',
    subscriptionName: 'subscriptions/chat',
    targetResource: '//chat.googleapis.com/spaces/-',
    eventType: 'google.workspace.chat.message.v1.created',
    notificationTopicName: 'projects/example/topics/chat',
    subscriptionPullName: 'projects/example/subscriptions/chat',
    serviceAccountKeyFilePath: 'service-account.json',
    userOAuthCredentialsFilePath: 'oauth.json',
  },
} satisfies InboundServeConfig;

const gmailResource = (
  overrides: Partial<GmailMessageResource> = {},
): GmailMessageResource => ({
  id: 'm1',
  threadId: 't1',
  internalDate: String(Date.parse('2026-12-24T03:00:00Z')),
  labelIds: [],
  ...overrides,
  payload: {
    headers: [
      { name: 'From', value: 'sender@example.com' },
      { name: 'Subject', value: 'subject' },
    ],
    mimeType: 'text/plain',
    body: { data: Buffer.from('body').toString('base64url') },
    ...overrides.payload,
  },
});

const gmailDelivery = (): InboundPushDelivery => ({
  ackId: 'ack-1',
  publishTimeIso: '2026-12-24T02:59:00Z',
  attributes: {},
  dataBase64: Buffer.from(
    JSON.stringify({ emailAddress: 'user@example.com', historyId: 'h1' }),
  ).toString('base64'),
});

const chatDelivery = (): InboundPushDelivery => ({
  ackId: 'ack-chat-1',
  publishTimeIso: '2026-12-24T02:59:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(
    JSON.stringify({
      message: {
        name: 'spaces/s/messages/m1',
        sender: { name: 'users/2' },
        createTime: '2026-12-24T03:00:00Z',
        text: 'message',
      },
    }),
  ).toString('base64'),
});

type Harness = {
  useCase: ServeInboundMessagesUseCase;
  deps: Record<string, unknown>;
  lines: string[];
  logs: string[];
  timestamps: string[];
  processMessages: { execute: jest.Mock };
};

const harness = (
  options: { dryRun?: boolean; skipLabel?: boolean } = {},
): Harness => {
  let timestampCounter = 0;
  const timestamps: string[] = [];
  const clock = {
    nowIso: jest.fn(() => {
      timestampCounter += 1;
      const timestamp = `2026-12-24T03:00:${String(timestampCounter).padStart(2, '0')}Z`;
      timestamps.push(timestamp);
      return timestamp;
    }),
  };
  const lines: string[] = [];
  const logs: string[] = [];
  const processed = new Set<string>();
  const state: InboundServeState = {
    serviceStartedAtIso: '2026-12-24T02:00:00Z',
    gmailHistoryId: 'h0',
    gmailLastSuccessAtIso: '2026-12-24T02:00:00Z',
    gmailMessagesListedAtIso: '2026-12-24T02:00:00Z',
    chatLastSuccessAtIso: '2026-12-24T02:00:00Z',
    gmailWatchExpiresAtIso: null,
    chatSubscriptionName: null,
    chatSubscriptionExpiresAtIso: null,
    lastSweepAtIso: null,
    chatBaselineAtIso: null,
    recentNewTaskCreatedAtIso: [],
  };
  const processMessages = {
    execute: jest.fn(
      async (input: Parameters<ProcessInboundMessagesUseCase['execute']>[0]) =>
        new ProcessInboundMessagesUseCase({
          triageRepository: {
            runTriage: jest.fn(async ({ prompt }: { prompt: string }) => {
              if (prompt.includes('{"names": string[]}'))
                return {
                  rawText: JSON.stringify({ names: [] }),
                  inputTokens: 1,
                  outputTokens: 1,
                };
              return {
                rawText: JSON.stringify({
                  judgements: input.messages.map((message) => ({
                    messageId: message.messageId,
                    category: 'action',
                    candidateIssueUrl: 'new',
                  })),
                }),
                inputTokens: 1,
                outputTokens: 1,
              };
            }),
          },
          taskRepository: {
            searchOpenTasksMentioning: jest.fn().mockResolvedValue([]),
            searchOpenTasksRecordingConversation: jest
              .fn()
              .mockResolvedValue([]),
            findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
            commentOnTask: jest.fn().mockResolvedValue(undefined),
            createTask: jest.fn().mockResolvedValue({
              issueUrl: 'https://github.com/example/tasks/issues/1',
              title: 'new task',
            }),
          },
          processedStateRepository: {
            isProcessed: async (key: string) => processed.has(key),
            markProcessed: async (keys: string[]) => {
              keys.forEach((key) => processed.add(key));
            },
          },
          threadIdOfRfcMessageId: jest.fn().mockResolvedValue(null),
        }).execute(input),
    ),
  };
  const deps = {
    processMessages,
    project: {
      projectCode: 'example',
      taskRepository: 'example/tasks',
      criteriaFilePath: 'criteria.md',
      skipLabelIds: options.skipLabel ? ['SKIP_LABEL'] : [],
      newTaskLabelNames: [],
      newTaskLabelRules: [],
      maxNewTasksPer10Minutes: 10,
    },
    triageModel: 'model',
    loadCriteriaText: () => 'criteria',
    config,
    pushSubscription: {
      pull: jest.fn(),
      acknowledge: jest.fn().mockResolvedValue(undefined),
    },
    gmailApi: {
      listHistoryMessageIds: jest.fn().mockResolvedValue({
        kind: 'ok',
        historyId: 'h1',
        messageIds: ['m1'],
        otherMessageIds: [],
      }),
      listMessageIdsSince: jest.fn().mockResolvedValue([]),
      findThreadIdByRfcMessageId: jest.fn().mockResolvedValue(null),
      currentHistoryId: jest.fn().mockResolvedValue('h1'),
      getMessage: jest
        .fn()
        .mockResolvedValue(
          gmailResource(options.skipLabel ? { labelIds: ['SKIP_LABEL'] } : {}),
        ),
      getAttachment: jest.fn(),
      ensureLabelIds: jest.fn().mockResolvedValue({}),
      addLabel: jest.fn().mockResolvedValue(undefined),
      renewWatch: jest
        .fn()
        .mockResolvedValue({ expiresAtIso: '2099-01-01T00:00:00Z' }),
    },
    chatSubscriptionApi: {
      ensureSubscription: jest.fn().mockResolvedValue({
        name: 'subscriptions/chat',
        expireTimeIso: '2099-01-01T00:00:00Z',
      }),
    },
    stateRepository: {
      load: () => state,
      update: (
        change: (current: InboundServeState) => Partial<InboundServeState>,
      ) => Object.assign(state, change(state)),
    },
    stallIssueRepository: {
      findOpenStallIssueUrl: jest.fn().mockResolvedValue(null),
      createStallIssue: jest
        .fn()
        .mockResolvedValue('https://github.com/example/tasks/issues/2'),
    },
    logWriter: { write: (line: string) => logs.push(line) },
    clock,
    recordIngestResult: jest.fn().mockResolvedValue(undefined),
    pendingIngestRecordRepository: {
      load: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockResolvedValue(undefined),
    },
    sleep: jest.fn().mockResolvedValue(undefined),
    dryRun: options.dryRun ?? false,
    stageTimingWriter: { write: (line: string) => lines.push(line) },
  };
  const useCase = new ServeInboundMessagesUseCase(deps);
  return { useCase, deps, lines, logs, timestamps, processMessages };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseJsonRecord = (line: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(line);
  if (!isRecord(value)) throw new Error('Expected a JSON object');
  return value;
};

const isInboundStageTimingInput = (
  value: Record<string, unknown>,
): value is InboundStageTimingInput =>
  (value.source === 'gmail' || value.source === 'chat') &&
  typeof value.messageId === 'string' &&
  typeof value.publishTimeIso === 'string' &&
  typeof value.receivedAtIso === 'string' &&
  (value.historyFetchedAtIso === null ||
    typeof value.historyFetchedAtIso === 'string') &&
  (value.pullStartedAtIso === undefined ||
    value.pullStartedAtIso === null ||
    typeof value.pullStartedAtIso === 'string') &&
  (value.pullEndedAtIso === undefined ||
    value.pullEndedAtIso === null ||
    typeof value.pullEndedAtIso === 'string') &&
  (value.lockAcquiredAtIso === undefined ||
    value.lockAcquiredAtIso === null ||
    typeof value.lockAcquiredAtIso === 'string') &&
  (value.candidateSearchStartedAtIso === undefined ||
    value.candidateSearchStartedAtIso === null ||
    typeof value.candidateSearchStartedAtIso === 'string') &&
  (value.candidateSearchEndedAtIso === undefined ||
    value.candidateSearchEndedAtIso === null ||
    typeof value.candidateSearchEndedAtIso === 'string') &&
  (value.triageStartedAtIso === null ||
    typeof value.triageStartedAtIso === 'string') &&
  (value.triageEndedAtIso === null ||
    typeof value.triageEndedAtIso === 'string') &&
  (value.githubWrittenAtIso === null ||
    typeof value.githubWrittenAtIso === 'string') &&
  typeof value.outcome === 'string' &&
  typeof value.dryRun === 'boolean';

const parsedLine = (lines: string[]): InboundStageTimingInput => {
  expect(lines).toHaveLength(1);
  const line = lines[0];
  if (line === undefined) throw new Error('Expected one stage timing line');
  const value = parseJsonRecord(line);
  if (!isInboundStageTimingInput(value)) {
    throw new Error('Expected an inbound stage timing input');
  }
  return value;
};

describe('ServeInboundMessagesUseCase stage timing', () => {
  it('writes Gmail stage timing for a processed message with ordered fake-clock timestamps', async () => {
    const fakes = harness();
    await fakes.useCase.handleGmailDeliveries([gmailDelivery()]);
    const line = parsedLine(fakes.lines);
    const lineRecord = line as unknown as Record<string, unknown>;
    expect(line).toEqual(
      expect.objectContaining({
        source: 'gmail',
        messageId: 'm1',
        publishTimeIso: '2026-12-24T02:59:00Z',
      }),
    );
    expect(typeof line.historyFetchedAtIso).toBe('string');
    expect(typeof lineRecord.pullStartedAtIso).toBe('string');
    expect(typeof lineRecord.pullEndedAtIso).toBe('string');
    expect(typeof lineRecord.lockAcquiredAtIso).toBe('string');
    expect(typeof lineRecord.candidateSearchStartedAtIso).toBe('string');
    expect(typeof lineRecord.candidateSearchEndedAtIso).toBe('string');
    expect(typeof line.triageStartedAtIso).toBe('string');
    expect(typeof line.triageEndedAtIso).toBe('string');
    const ordered = [
      line.receivedAtIso,
      line.historyFetchedAtIso,
      line.triageStartedAtIso,
      line.triageEndedAtIso,
      line.githubWrittenAtIso,
    ];
    expect(ordered.every((value): value is string => value !== null)).toBe(
      true,
    );
    expect(ordered).toEqual([...ordered].sort());
    ordered.forEach((value) => expect(fakes.timestamps).toContain(value));
  });

  it('writes null Gmail history timing for a chat delivery', async () => {
    const fakes = harness();
    await fakes.useCase.handleChatDeliveries([chatDelivery()]);
    expect(parsedLine(fakes.lines).historyFetchedAtIso).toBeNull();
  });

  it.each([
    { name: 'a GitHub write', dryRun: false, githubWritten: true },
    { name: 'a dry run', dryRun: true, githubWritten: false },
  ])('records GitHub timing for $name', async ({ dryRun, githubWritten }) => {
    const fakes = harness({ dryRun });
    await fakes.useCase.handleGmailDeliveries([gmailDelivery()]);
    const line = parsedLine(fakes.lines);
    if (githubWritten) {
      expect(line.githubWrittenAtIso).not.toBeNull();
      if (line.githubWrittenAtIso === null || line.triageEndedAtIso === null) {
        throw new Error('Expected completed stage timings');
      }
      expect(line.githubWrittenAtIso >= line.triageEndedAtIso).toBe(true);
    } else {
      expect(line.githubWrittenAtIso).toBeNull();
      expect(line.dryRun).toBe(true);
    }
  });

  it('records null triage timing for a message skipped before triage', async () => {
    const fakes = harness({ skipLabel: true });
    await fakes.useCase.handleGmailDeliveries([gmailDelivery()]);
    const line = parsedLine(fakes.lines);
    const lineRecord = line as unknown as Record<string, unknown>;
    expect(line.triageStartedAtIso).toBeNull();
    expect(line.triageEndedAtIso).toBeNull();
    for (const field of [
      'pullStartedAtIso',
      'pullEndedAtIso',
      'lockAcquiredAtIso',
      'candidateSearchStartedAtIso',
      'candidateSearchEndedAtIso',
    ]) {
      expect(
        typeof lineRecord[field] === 'string' || lineRecord[field] === null,
      ).toBe(true);
    }
  });

  it('continues processing when the stage timing writer fails', async () => {
    const fakes = harness();
    const error = new Error('stage timing write failed');
    const stageTimingWriter = {
      write: jest.fn(() => {
        throw error;
      }),
    };
    const useCase = new ServeInboundMessagesUseCase({
      ...fakes.deps,
      stageTimingWriter,
    });
    await expect(
      useCase.handleGmailDeliveries([gmailDelivery()]),
    ).resolves.toBe(undefined);
    const failureLines = fakes.logs
      .map(parseJsonRecord)
      .filter((line) => line.outcome === 'stageTimingWriteFailed');
    expect(failureLines).toHaveLength(1);
    expect(
      fakes.logs
        .map(parseJsonRecord)
        .filter((line) => line.outcome !== 'stageTimingWriteFailed'),
    ).toHaveLength(1);
    const failureLine = failureLines[0];
    if (failureLine === undefined) throw new Error('Expected a failure log');
    expect(failureLine).toEqual(
      expect.objectContaining({
        outcome: 'stageTimingWriteFailed',
        messageId: 'm1',
        source: 'gmail',
      }),
    );
    expect(typeof failureLine.reason).toBe('string');
    expect(failureLine.reason).toContain(error.message);
  });

  it('keeps task repository class instance methods when processing a message', async () => {
    class FakeTaskRepository implements InboundTaskRepository {
      async searchOpenTasksMentioning(
        _taskRepository: string,
        _searchText: string,
        _options?: InboundTaskSearchOptions,
      ): Promise<CandidateTask[]> {
        return [];
      }

      async searchOpenTasksRecordingConversation(
        _taskRepository: string,
        _conversationId: string,
      ): Promise<CandidateTask[]> {
        return [];
      }

      async findTaskByExactTitleUpdatedSince(
        _input: Parameters<
          InboundTaskRepository['findTaskByExactTitleUpdatedSince']
        >[0],
      ): Promise<CandidateTask | null> {
        return null;
      }

      async commentOnTask(_issueUrl: string, _body: string): Promise<void> {}

      async createTask(
        _input: Parameters<InboundTaskRepository['createTask']>[0],
      ): Promise<CandidateTask> {
        return {
          issueUrl: 'https://github.com/example/tasks/issues/1',
          title: 'new task',
        };
      }
    }

    const fakes = harness();
    fakes.processMessages.execute.mockImplementation(
      async (input: Parameters<ProcessInboundMessagesUseCase['execute']>[0]) =>
        new ProcessInboundMessagesUseCase({
          triageRepository: {
            runTriage: jest.fn().mockResolvedValue({
              rawText: JSON.stringify({
                judgements: input.messages.map((message) => ({
                  messageId: message.messageId,
                  category: 'action',
                  candidateIssueUrl: 'new',
                })),
              }),
              inputTokens: 1,
              outputTokens: 1,
            }),
          },
          taskRepository: new FakeTaskRepository(),
          processedStateRepository: {
            isProcessed: async () => false,
            markProcessed: async () => undefined,
          },
          threadIdOfRfcMessageId: jest.fn().mockResolvedValue(null),
        }).execute(input),
    );

    await fakes.useCase.handleGmailDeliveries([gmailDelivery()]);

    expect(fakes.logs).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"outcome":"taskCreated"'),
      ]),
    );
    const line = parsedLine(fakes.lines);
    expect(line.outcome).toBe('taskCreated');
    expect(line.githubWrittenAtIso).not.toBeNull();
  });

  it('keeps the existing stdout log line for the processed message', async () => {
    const fakes = harness();
    await fakes.useCase.handleGmailDeliveries([gmailDelivery()]);
    expect(
      fakes.logs.filter((line) => line.includes('"messageId":"m1"')),
    ).toHaveLength(1);
  });
});
