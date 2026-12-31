import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';

const config: InboundServeConfig = {
  stateFilePath: '/tmp/state.json',
  sweepIntervalMinutes: 15,
  stallThresholdMinutes: 15,
  renewalMarginMinutes: 60,
  gmail: {
    mailboxAddress: 'user@example.com',
    topicName: 'gmail-topic',
    subscriptionName: 'gmail-subscription',
    serviceAccountKeyFilePath: '/tmp/key',
    userOAuthCredentialsFilePath: '/tmp/oauth',
    receivedLabelNames: {
      recorded: 'recorded',
      newTask: 'new-task',
      noAction: 'no-action',
    },
  },
  chat: {
    mailboxUserName: 'users/mailbox',
    subscriptionName: 'chat-subscription',
    targetResource: '//chat.googleapis.com/spaces/-',
    eventType: 'google.workspace.chat.message.v1.created',
    notificationTopicName: 'chat-topic',
    subscriptionPullName: 'chat-pull',
    serviceAccountKeyFilePath: '/tmp/key',
    userOAuthCredentialsFilePath: '/tmp/oauth',
  },
};

const gmailDelivery: InboundPushDelivery = {
  ackId: 'gmail-ack',
  publishTimeIso: '2026-12-25T00:00:00Z',
  attributes: {},
  dataBase64: Buffer.from(
    JSON.stringify({ emailAddress: 'user@example.com', historyId: 'h1' }),
  ).toString('base64'),
};

const chatDelivery: InboundPushDelivery = {
  ackId: 'chat-ack',
  publishTimeIso: '2026-12-25T00:00:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(
    JSON.stringify({
      message: {
        name: 'spaces/example/messages/m1',
        sender: { name: 'users/sender' },
        createTime: '2026-12-25T00:31:00Z',
        text: 'message',
      },
    }),
  ).toString('base64'),
};

class FakeState {
  state: InboundServeState = {
    serviceStartedAtIso: '2026-12-25T00:00:00Z',
    gmailHistoryId: 'h0',
    gmailLastSuccessAtIso: '2026-12-25T00:00:00Z',
    gmailMessagesListedAtIso: '2026-12-25T00:00:00Z',
    chatLastSuccessAtIso: '2026-12-25T00:00:00Z',
    gmailWatchExpiresAtIso: null,
    chatSubscriptionName: null,
    chatSubscriptionExpiresAtIso: null,
    lastSweepAtIso: null,
    chatBaselineAtIso: null,
    recentNewTaskCreatedAtIso: [],
  };
  readonly changes: Array<Partial<InboundServeState>> = [];
  load = (): InboundServeState => this.state;
  update = (
    change: (current: InboundServeState) => Partial<InboundServeState>,
  ): InboundServeState => {
    const next = change(this.state);
    this.changes.push(next);
    this.state = { ...this.state, ...next };
    return this.state;
  };
}

const makeTest = (processResult: {
  outcome: 'ignored' | 'searchRateLimited';
}) => {
  const state = new FakeState();
  const logs: string[] = [];
  const processMessages = {
    isProcessed: jest.fn().mockResolvedValue(false),
    execute: jest.fn().mockResolvedValue({
      outcomes: [
        {
          messageKey: 'gmail:m1',
          outcome: processResult.outcome,
          reason:
            processResult.outcome === 'searchRateLimited'
              ? 'GitHub REST quota refusing until 2026-12-25T01:00:00Z'
              : undefined,
          resetAtEpochSeconds:
            processResult.outcome === 'searchRateLimited'
              ? Date.parse('2026-12-25T01:00:00Z') / 1000
              : undefined,
        },
      ],
      triageUsages: [],
    }),
  };
  const deps = {
    processMessages,
    project: {
      projectCode: 'example',
      taskRepository: 'example/tasks',
      projectUrl: 'https://github.com/users/example/projects/7',
      criteriaFilePath: '/tmp/criteria',
      skipLabelIds: [],
      newTaskLabelNames: [],
      newTaskLabelRules: [],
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
        kind: 'ok' as const,
        historyId: 'h1',
        messageIds: ['m1'],
      }),
      listMessageIdsSince: jest.fn().mockResolvedValue([]),
      findThreadIdByRfcMessageId: jest.fn().mockResolvedValue(null),
      currentHistoryId: jest.fn().mockResolvedValue('h1'),
      getMessage: jest.fn().mockResolvedValue({
        id: 'm1',
        threadId: 'thread-m1',
        internalDate: String(Date.parse('2026-12-25T00:00:00Z')),
        labelIds: [],
        payload: {
          headers: [{ name: 'From', value: 'sender@example.com' }],
          mimeType: 'text/plain',
          body: { data: Buffer.from('body').toString('base64url') },
        },
      }),
      ensureLabelIds: jest.fn().mockResolvedValue({}),
      addLabel: jest.fn().mockResolvedValue(undefined),
      renewWatch: jest
        .fn()
        .mockResolvedValue({ expiresAtIso: '2099-01-01T00:00:00Z' }),
    },
    chatSubscriptionApi: {
      ensureSubscription: jest.fn().mockResolvedValue({
        name: 'chat-subscription',
        expireTimeIso: '2099-01-01T00:00:00Z',
      }),
    },
    stateRepository: state,
    stallIssueRepository: {
      findOpenStallIssueUrl: jest.fn().mockResolvedValue(null),
      createStallIssue: jest
        .fn()
        .mockResolvedValue('https://example.invalid/stall'),
    },
    logWriter: { write: jest.fn((line: string) => logs.push(line)) },
    clock: { nowIso: jest.fn().mockReturnValue('2026-12-25T00:30:00Z') },
    recordIngestResult: jest.fn().mockResolvedValue(undefined),
    pendingIngestRecordRepository: {
      load: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockResolvedValue(undefined),
    },
    dryRun: false,
  };
  return { state, logs, deps };
};

const startSearchRateLimitWait = (
  useCase: ServeInboundMessagesUseCase,
  source: 'chat' | 'gmail',
  delivery: InboundPushDelivery,
) =>
  source === 'chat'
    ? useCase.handleGmailDeliveries([gmailDelivery])
    : useCase.handleGmailDeliveries([delivery]);

describe('ServeInboundMessagesUseCase search rate-limit wait', () => {
  it.each([
    ['chat', 'chatLastSuccessAtIso', chatDelivery],
    ['gmail', 'gmailLastSuccessAtIso', gmailDelivery],
  ] as const)(
    '%s records empty cycles and holds deliveries',
    async (source, key, delivery) => {
      const test = makeTest({ outcome: 'searchRateLimited' });
      const useCase = new ServeInboundMessagesUseCase(test.deps);
      await useCase.handleGmailDeliveries([gmailDelivery]);
      await (source === 'chat'
        ? useCase.handleChatDeliveries([])
        : useCase.handleGmailDeliveries([]));
      expect(test.state.state[key]).toBe('2026-12-25T00:30:00Z');
      await (source === 'chat'
        ? useCase.handleChatDeliveries([delivery])
        : useCase.handleGmailDeliveries([delivery]));
      const heldKeys =
        source === 'chat'
          ? test.state.state.chatHeldDeliveryKeys
          : test.state.state.gmailHeldDeliveryKeys;
      expect(heldKeys).toEqual(expect.arrayContaining([expect.any(String)]));
      expect(test.logs.join('\n')).toContain('holding');
    },
  );

  it('describes held chat deliveries and the reset time in the stall alert', async () => {
    const rateLimitErrorText =
      'GitHub REST quota refusing until 2026-12-25T01:00:00Z';
    const resetMatch = /refusing until (\S+)/.exec(rateLimitErrorText);
    if (resetMatch === null)
      throw new Error('reset time missing from fake error');
    const resetTime = resetMatch[1];
    const test = makeTest({ outcome: 'searchRateLimited' });
    test.deps.processMessages.execute.mockResolvedValueOnce({
      outcomes: [
        {
          messageKey: 'gmail:m1',
          outcome: 'searchRateLimited',
          reason: rateLimitErrorText,
          resetAtEpochSeconds: Date.parse(resetTime) / 1000,
        },
      ],
      triageUsages: [],
    });
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await useCase.handleGmailDeliveries([gmailDelivery]);
    await useCase.handleChatDeliveries([chatDelivery]);
    await useCase.checkStalls();
    const body = JSON.stringify(
      test.deps.stallIssueRepository.createStallIssue.mock.calls,
    );
    expect(body).not.toContain('no error recorded');
    expect(body).toContain('rate limit');
    expect(body).toContain('held');
    expect(body).toContain(new Date(Date.parse(resetTime)).toISOString());
  });

  it.each([
    ['chat', 'chatLastSuccessAtIso', chatDelivery],
    ['gmail', 'gmailLastSuccessAtIso', gmailDelivery],
  ] as const)(
    'records success on each held %s pull cycle',
    async (source, key, delivery) => {
      const test = makeTest({ outcome: 'searchRateLimited' });
      const useCase = new ServeInboundMessagesUseCase(test.deps);
      await startSearchRateLimitWait(useCase, source, delivery);

      test.deps.clock.nowIso.mockReturnValue('2026-12-25T00:30:00Z');
      await (source === 'chat'
        ? useCase.handleChatDeliveries([delivery])
        : useCase.handleGmailDeliveries([delivery]));
      expect(test.state.state[key]).toBe('2026-12-25T00:30:00Z');

      test.deps.clock.nowIso.mockReturnValue('2026-12-25T00:35:00Z');
      await (source === 'chat'
        ? useCase.handleChatDeliveries([delivery])
        : useCase.handleGmailDeliveries([delivery]));
      expect(test.state.state[key]).toBe('2026-12-25T00:35:00Z');
      expect(test.deps.pushSubscription.acknowledge).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['chat', 'chatLastSuccessAtIso', chatDelivery],
    ['gmail', 'gmailLastSuccessAtIso', gmailDelivery],
  ] as const)(
    'processes held %s deliveries after the wait and records a failure',
    async (source, key, delivery) => {
      const test = makeTest({ outcome: 'searchRateLimited' });
      const useCase = new ServeInboundMessagesUseCase(test.deps);
      await startSearchRateLimitWait(useCase, source, delivery);

      test.deps.clock.nowIso.mockReturnValue('2026-12-25T00:30:00Z');
      await (source === 'chat'
        ? useCase.handleChatDeliveries([delivery])
        : useCase.handleGmailDeliveries([delivery]));
      test.deps.clock.nowIso.mockReturnValue('2026-12-25T01:01:00Z');
      test.deps.processMessages.execute.mockResolvedValueOnce({
        outcomes: [
          {
            messageKey:
              source === 'chat'
                ? 'chat:spaces/example/messages/m1'
                : 'gmail:m1',
            outcome: 'failed',
            reason: 'processing failed',
          },
        ],
        triageUsages: [],
      });

      await expect(
        source === 'chat'
          ? useCase.handleChatDeliveries([delivery])
          : useCase.handleGmailDeliveries([delivery]),
      ).rejects.toThrow();
      expect(test.state.state[key]).toBe('2026-12-25T00:30:00Z');
      expect(test.deps.pushSubscription.acknowledge).not.toHaveBeenCalled();
    },
  );

  it('keeps Gmail sweep success time unchanged during the wait', async () => {
    const test = makeTest({ outcome: 'searchRateLimited' });
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await useCase.handleGmailDeliveries([gmailDelivery]);
    test.deps.clock.nowIso.mockReturnValue('2026-12-25T00:30:00Z');

    await useCase.sweepGmail();

    expect(test.state.state.gmailLastSuccessAtIso).toBe('2026-12-25T00:00:00Z');
  });

  it('keeps the chat baseline from construction when held chat delivery is later processed', async () => {
    const test = makeTest({ outcome: 'searchRateLimited' });
    test.state.state.chatLastSuccessAtIso = null;
    test.state.state.chatBaselineAtIso = null;
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await startSearchRateLimitWait(useCase, 'chat', chatDelivery);
    test.deps.clock.nowIso.mockReturnValue('2026-12-25T01:01:00Z');
    test.deps.processMessages.execute.mockResolvedValueOnce({
      outcomes: [{ messageKey: 'chat:m1', outcome: 'ignored' }],
      triageUsages: [],
    });

    await useCase.handleChatDeliveries([chatDelivery]);

    expect(test.state.state.chatBaselineAtIso).toBe('2026-12-25T00:30:00Z');
  });
});
