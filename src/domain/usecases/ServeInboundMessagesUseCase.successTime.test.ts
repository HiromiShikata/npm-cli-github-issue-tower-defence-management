import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import type { InboundMessageOutcome } from './ProcessInboundMessagesUseCase';

type PendingRecord = {
  outcomes: InboundMessageOutcome[];
  messages: InboundMessage[];
  nowIso: string;
};

const config = {
  stateFilePath: '/tmp/state.json',
  sweepIntervalMinutes: 15,
  stallThresholdMinutes: 15,
  renewalMarginMinutes: 60,
  gmail: {
    mailboxAddress: 'user@example.com',
    topicName: 'projects/example/topics/gmail',
    subscriptionName: 'projects/example/subscriptions/gmail',
    serviceAccountKeyFilePath: '/tmp/key',
    userOAuthCredentialsFilePath: '/tmp/oauth',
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
    serviceAccountKeyFilePath: '/tmp/key',
    userOAuthCredentialsFilePath: '/tmp/oauth',
  },
} satisfies InboundServeConfig;

const delivery = (data: unknown, ackId = 'ack-1'): InboundPushDelivery => ({
  ackId,
  publishTimeIso: '2026-12-13T00:00:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(JSON.stringify(data)).toString('base64'),
});

const gmailResource = (id: string): GmailMessageResource => ({
  id,
  threadId: `thread-${id}`,
  internalDate: String(Date.UTC(2026, 11, 13)),
  labelIds: [],
  payload: {
    headers: [
      { name: 'From', value: 'sender@example.com' },
      { name: 'Subject', value: 'subject' },
    ],
    mimeType: 'text/plain',
    body: { data: Buffer.from('body').toString('base64url') },
  },
});

class FakeState {
  state: InboundServeState = {
    serviceStartedAtIso: '2026-12-12T23:00:00Z',
    gmailHistoryId: 'h0',
    gmailLastSuccessAtIso: '2026-12-12T23:59:00Z',
    gmailMessagesListedAtIso: '2026-12-12T23:59:00Z',
    chatLastSuccessAtIso: '2026-12-12T23:59:00Z',
    gmailWatchExpiresAtIso: null,
    chatSubscriptionName: null,
    chatSubscriptionExpiresAtIso: null,
    lastSweepAtIso: null,
    chatBaselineAtIso: null,
    recentNewTaskCreatedAtIso: [],
    gmailListFloorIso: null,
    gmailHistoryCursorObtainedAtIso: null,
    consumedCodeHolds: [],
    gmailGoneMessageIds: [],
    gmailPendingRetries: [],
    gmailPendingLabels: [],
    ...Object.assign(
      {},
      {
        gmailHeldDeliveriesPending: false,
        chatHeldDeliveriesPending: false,
      },
    ),
  };
  writes = 0;
  changes: Array<Partial<InboundServeState>> = [];
  load() {
    return this.state;
  }
  update(change: (current: typeof this.state) => Partial<typeof this.state>) {
    const next = change(this.state);
    this.changes.push(next);
    this.state = { ...this.state, ...next };
    this.writes += 1;
    return this.state;
  }
}

const dependencies = (overrides: Record<string, unknown> = {}) => {
  const state = new FakeState();
  const acked: string[] = [];
  const labels: string[] = [];
  const logs: string[] = [];
  const processMessages = {
    isProcessed: jest.fn().mockResolvedValue(false),
    execute: jest.fn().mockResolvedValue({
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
      triageUsages: [],
    }),
  };
  const pendingRecords: PendingRecord[] = [];
  const pendingIngestRecordRepository = {
    records: pendingRecords,
    load: jest.fn(async (): Promise<PendingRecord[]> => pendingRecords),
    save: jest.fn(async (records: PendingRecord[]): Promise<void> => {
      pendingRecords.splice(0, pendingRecords.length, ...records);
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
    triageAvailability: jest.fn().mockReturnValue(true),
    pushSubscription: {
      pull: jest.fn(),
      acknowledge: jest.fn(async (_name: string, ids: string[]) => {
        acked.push(...ids);
      }),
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
        .mockImplementation((id: string) => gmailResource(id)),
      getAttachment: jest.fn(),
      ensureLabelIds: jest.fn().mockResolvedValue({ 'no-action': 'label-1' }),
      addLabel: jest.fn(async (_messageId: string, labelId: string) => {
        labels.push(labelId);
      }),
      renewWatch: jest
        .fn()
        .mockResolvedValue({ expiresAtIso: '2026-12-14T00:00:00Z' }),
    },
    chatSubscriptionApi: {
      ensureSubscription: jest.fn().mockResolvedValue({
        name: 'subscriptions/chat',
        expireTimeIso: '2026-12-14T00:00:00Z',
      }),
    },
    stateRepository: state,
    stallIssueRepository: {
      findOpenStallIssueUrl: jest.fn().mockResolvedValue(null),
      createStallIssue: jest
        .fn()
        .mockResolvedValue('https://github.com/example/tasks/issues/2'),
    },
    logWriter: { write: jest.fn((line: string) => logs.push(line)) },
    clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T00:01:00Z') },
    recordIngestResult: jest.fn().mockResolvedValue(undefined),
    pendingIngestRecordRepository,
    dryRun: false,
    ...overrides,
  };
  return { deps, state, processMessages, labels, logs, acked };
};

const successWrites = (
  state: FakeState,
  key: 'gmailLastSuccessAtIso' | 'chatLastSuccessAtIso',
) =>
  state.changes.filter((change) => key in change).map((change) => change[key]);

const chatDelivery = (id: string): InboundPushDelivery =>
  delivery(
    {
      message: {
        name: id,
        sender: { name: 'users/2' },
        createTime: '2026-12-13T00:02:00Z',
        text: 'message',
      },
    },
    `ack-${id}`,
  );

const deferred = <Value>() => {
  let resolvePromise: (value: Value | PromiseLike<Value>) => void = () =>
    undefined;
  const promise = new Promise<Value>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
};

type ProcessInputWithSuccessCallback = {
  onMessageSucceeded?: (messageKey: string) => void;
};

describe('ServeInboundMessagesUseCase success time recording', () => {
  it.each([
    {
      source: 'gmail',
      key: 'gmailLastSuccessAtIso',
      deferredOutcome: 'rateLimited',
    },
    {
      source: 'gmail',
      key: 'gmailLastSuccessAtIso',
      deferredOutcome: 'searchRateLimited',
    },
    {
      source: 'chat',
      key: 'chatLastSuccessAtIso',
      deferredOutcome: 'rateLimited',
    },
    {
      source: 'chat',
      key: 'chatLastSuccessAtIso',
      deferredOutcome: 'searchRateLimited',
    },
  ] as const)(
    'keeps $key unchanged when $source is deferred before any message succeeds',
    async ({ source, key, deferredOutcome }) => {
      const { deps, state } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [
              {
                messageKey: `${source}:m1`,
                outcome: deferredOutcome,
                ...(deferredOutcome === 'searchRateLimited'
                  ? { reason: 'quota', resetAtEpochSeconds: null }
                  : {}),
              },
            ],
            triageUsages: [],
          }),
        },
      });
      if (source === 'gmail') {
        deps.gmailApi.getMessage.mockResolvedValue(gmailResource('m1'));
        const useCase = new ServeInboundMessagesUseCase(deps);
        await useCase.handleGmailDeliveries([
          delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
        ]);
      } else {
        state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
        const useCase = new ServeInboundMessagesUseCase(deps);
        await useCase.handleChatDeliveries([chatDelivery('m1')]);
      }
      expect(state.state[key]).toBe('2026-12-12T23:59:00Z');
      expect(successWrites(state, key)).toEqual([]);
      expect(state.state.gmailHistoryId).toBe('h0');
    },
  );

  it('persists Gmail success time before a pending execute call completes', async () => {
    const processing = deferred<{
      outcomes: InboundMessageOutcome[];
      triageUsages: [];
    }>();
    let onMessageSucceeded: ((messageKey: string) => void) | undefined;
    const { deps, state } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn((input: ProcessInputWithSuccessCallback) => {
          onMessageSucceeded = input.onMessageSucceeded;
          input.onMessageSucceeded?.('gmail:m1');
          return processing.promise;
        }),
      },
    });
    deps.gmailApi.getMessage.mockResolvedValue(gmailResource('m1'));
    const useCase = new ServeInboundMessagesUseCase(deps);
    const cycle = useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(state.state.gmailLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:10:00Z');
    onMessageSucceeded?.('gmail:m2');
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:20:00Z');
    state.state.chatLastSuccessAtIso = '2026-12-13T00:20:00Z';
    await useCase.checkStalls();
    expect(deps.stallIssueRepository.createStallIssue).not.toHaveBeenCalled();
    processing.resolve({ outcomes: [], triageUsages: [] });
    await cycle;
  });

  it('persists Chat success time during the second pending execute call', async () => {
    const processing = deferred<{
      outcomes: InboundMessageOutcome[];
      triageUsages: [];
    }>();
    let secondOnMessageSucceeded: ((messageKey: string) => void) | undefined;
    const { deps, state } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest
          .fn()
          .mockImplementationOnce((input: ProcessInputWithSuccessCallback) => {
            input.onMessageSucceeded?.('chat:m1');
            return Promise.resolve({
              outcomes: [{ messageKey: 'chat:m1', outcome: 'ignored' }],
              triageUsages: [],
            });
          })
          .mockImplementationOnce((input: ProcessInputWithSuccessCallback) => {
            secondOnMessageSucceeded = input.onMessageSucceeded;
            input.onMessageSucceeded?.('chat:m2');
            return processing.promise;
          }),
      },
    });
    state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
    const useCase = new ServeInboundMessagesUseCase(deps);
    const cycle = useCase.handleChatDeliveries([
      chatDelivery('m1'),
      chatDelivery('m2'),
    ]);

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(state.state.chatLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:10:00Z');
    secondOnMessageSucceeded?.('chat:m3');
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:20:00Z');
    state.state.gmailLastSuccessAtIso = '2026-12-13T00:20:00Z';
    await useCase.checkStalls();
    expect(deps.stallIssueRepository.createStallIssue).not.toHaveBeenCalled();
    processing.resolve({ outcomes: [], triageUsages: [] });
    await cycle;
  });

  it.each(['gmail', 'chat'] as const)(
    'opens a stall issue when a %s cycle has not completed a message for over 15 minutes',
    async (source) => {
      const processing = deferred<{
        outcomes: InboundMessageOutcome[];
        triageUsages: [];
      }>();
      const { deps, state } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockReturnValue(processing.promise),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      const cycle =
        source === 'gmail'
          ? (() => {
              deps.gmailApi.getMessage.mockResolvedValue(gmailResource('m1'));
              return useCase.handleGmailDeliveries([
                delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
              ]);
            })()
          : (() => {
              state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
              return useCase.handleChatDeliveries([chatDelivery('m1')]);
            })();

      await new Promise<void>((resolve) => setImmediate(resolve));
      deps.clock.nowIso.mockReturnValue('2026-12-13T00:20:00Z');
      await useCase.checkStalls();

      expect(deps.stallIssueRepository.createStallIssue).toHaveBeenCalled();
      processing.resolve({ outcomes: [], triageUsages: [] });
      await cycle;
    },
  );

  it.each(['gmail', 'chat'])(
    'restores the previous %s success time when execute throws after its callback',
    async (source) => {
      const { deps, state } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn((input: ProcessInputWithSuccessCallback) => {
            input.onMessageSucceeded?.(`${source}:m1`);
            throw new Error('processing failed');
          }),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      if (source === 'gmail') {
        deps.gmailApi.getMessage.mockResolvedValue(gmailResource('m1'));
        await expect(
          useCase.handleGmailDeliveries([
            delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
          ]),
        ).rejects.toThrow();
      } else {
        state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
        await expect(
          useCase.handleChatDeliveries([chatDelivery('m1')]),
        ).rejects.toThrow();
      }
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe('2026-12-12T23:59:00Z');
    },
  );

  it.each(['gmail', 'chat'])(
    'restores the previous %s success time when execute returns failure after its callback',
    async (source) => {
      const { deps, state } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn((input: ProcessInputWithSuccessCallback) => {
            input.onMessageSucceeded?.(`${source}:m1`);
            return Promise.resolve({
              outcomes: [
                {
                  messageKey: `${source}:m1`,
                  outcome: 'failed',
                  reason: 'processing failed',
                },
              ],
              triageUsages: [],
            });
          }),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      if (source === 'gmail') {
        deps.gmailApi.getMessage.mockResolvedValue(gmailResource('m1'));
        await expect(
          useCase.handleGmailDeliveries([
            delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
          ]),
        ).rejects.toThrow();
      } else {
        state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
        await expect(
          useCase.handleChatDeliveries([chatDelivery('m1')]),
        ).rejects.toThrow();
      }
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe('2026-12-12T23:59:00Z');
    },
  );

  it.each([
    { source: 'gmail', key: 'gmailLastSuccessAtIso' as const },
    { source: 'chat', key: 'chatLastSuccessAtIso' as const },
  ])(
    'does not retain a successful message write when a later message fails in the same $source cycle',
    async ({ source, key }) => {
      const { deps, state } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [
              { messageKey: `${source}:m1`, outcome: 'ignored' },
              {
                messageKey: `${source}:m2`,
                outcome: 'failed',
                reason: 'test failure',
              },
            ],
            triageUsages: [],
          }),
        },
      });
      if (source === 'gmail') {
        deps.gmailApi.getMessage.mockImplementation((id: string) =>
          Promise.resolve(gmailResource(id)),
        );
        deps.gmailApi.listHistoryMessageIds.mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
        });
      } else {
        deps.processMessages.execute
          .mockReset()
          .mockResolvedValueOnce({
            outcomes: [{ messageKey: 'chat:m1', outcome: 'ignored' }],
            triageUsages: [],
          })
          .mockResolvedValueOnce({
            outcomes: [
              {
                messageKey: 'chat:m2',
                outcome: 'failed',
                reason: 'test failure',
              },
            ],
            triageUsages: [],
          });
        state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
      }
      const useCase = new ServeInboundMessagesUseCase(deps);
      const cycle =
        source === 'gmail'
          ? useCase.handleGmailDeliveries([
              delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
            ])
          : useCase.handleChatDeliveries([
              chatDelivery('m1'),
              chatDelivery('m2'),
            ]);
      await expect(cycle).rejects.toThrow();
      expect(state.state[key]).toBe('2026-12-12T23:59:00Z');
    },
  );

  it('raises the stall alert during a later Gmail cycle whose successful message is followed by failure', async () => {
    const labelOperation = deferred<void>();
    const { deps, state } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest
          .fn()
          .mockResolvedValueOnce({
            outcomes: [
              {
                messageKey: 'gmail:m1',
                outcome: 'failed',
                reason: 'test failure',
              },
            ],
            triageUsages: [],
          })
          .mockResolvedValueOnce({
            outcomes: [
              { messageKey: 'gmail:m1', outcome: 'ignored' },
              {
                messageKey: 'gmail:m2',
                outcome: 'failed',
                reason: 'test failure',
              },
            ],
            triageUsages: [],
          }),
      },
    });
    deps.gmailApi.getMessage.mockImplementation((id: string) =>
      Promise.resolve(gmailResource(id)),
    );
    deps.gmailApi.listHistoryMessageIds
      .mockResolvedValueOnce({
        kind: 'ok',
        historyId: 'h1',
        messageIds: ['m1'],
        otherMessageIds: [],
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        historyId: 'h2',
        messageIds: ['m2'],
        otherMessageIds: [],
      });
    deps.gmailApi.addLabel.mockImplementation(
      async () => labelOperation.promise,
    );
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow();
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:20:00Z');
    const laterCycle = useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h2' }),
    ]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await useCase.checkStalls();
    expect(deps.stallIssueRepository.createStallIssue).toHaveBeenCalled();
    expect(state.state.gmailLastSuccessAtIso).toBe('2026-12-12T23:59:00Z');
    labelOperation.resolve();
    await expect(laterCycle).rejects.toThrow();
    expect(state.state.gmailLastSuccessAtIso).toBe('2026-12-12T23:59:00Z');
  });

  it('raises the stall alert during a later chat cycle after a successful message and before a failure', async () => {
    const failingMessage = deferred<{
      outcomes: InboundMessageOutcome[];
      triageUsages: [];
    }>();
    const { deps, state } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest
          .fn()
          .mockResolvedValueOnce({
            outcomes: [
              {
                messageKey: 'chat:m1',
                outcome: 'failed',
                reason: 'test failure',
              },
            ],
            triageUsages: [],
          })
          .mockResolvedValueOnce({
            outcomes: [{ messageKey: 'chat:m1', outcome: 'ignored' }],
            triageUsages: [],
          })
          .mockImplementationOnce(() => failingMessage.promise),
      },
    });
    state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleChatDeliveries([chatDelivery('m1')]),
    ).rejects.toThrow();
    deps.clock.nowIso.mockReturnValue('2026-12-13T00:20:00Z');
    const laterCycle = useCase.handleChatDeliveries([
      chatDelivery('m1'),
      chatDelivery('m2'),
    ]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await useCase.checkStalls();
    expect(deps.stallIssueRepository.createStallIssue).toHaveBeenCalled();
    expect(state.state.chatLastSuccessAtIso).toBe('2026-12-12T23:59:00Z');
    failingMessage.resolve({
      outcomes: [
        {
          messageKey: 'chat:m2',
          outcome: 'failed',
          reason: 'test failure',
        },
      ],
      triageUsages: [],
    });
    await expect(laterCycle).rejects.toThrow();
    expect(state.state.chatLastSuccessAtIso).toBe('2026-12-12T23:59:00Z');
  });

  it.each([
    { source: 'gmail', key: 'gmailLastSuccessAtIso' as const },
    { source: 'chat', key: 'chatLastSuccessAtIso' as const },
  ] as const)(
    'records $key at cycle end when $source succeeds before a later message is deferred',
    async ({ source, key }) => {
      const clockIso = '2026-12-13T00:01:00Z';
      const { deps, state } = dependencies({
        clock: { nowIso: jest.fn().mockReturnValue(clockIso) },
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [
              { messageKey: `${source}:m1`, outcome: 'ignored' },
              { messageKey: `${source}:m2`, outcome: 'rateLimited' },
            ],
            triageUsages: [],
          }),
        },
      });
      if (source === 'gmail') {
        deps.gmailApi.getMessage.mockImplementation((id: string) =>
          Promise.resolve(gmailResource(id)),
        );
        deps.gmailApi.listHistoryMessageIds.mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
        });
        const useCase = new ServeInboundMessagesUseCase(deps);
        await useCase.handleGmailDeliveries([
          delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
        ]);
      } else {
        state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
        const useCase = new ServeInboundMessagesUseCase(deps);
        await useCase.handleChatDeliveries([
          chatDelivery('m1'),
          chatDelivery('m2'),
        ]);
      }
      expect(state.state[key]).toBe(clockIso);
      if (source === 'gmail') expect(state.state.gmailHistoryId).toBe('h0');
    },
  );

  it.each([
    { source: 'gmail', key: 'gmailLastSuccessAtIso' as const },
    { source: 'chat', key: 'chatLastSuccessAtIso' as const },
  ] as const)(
    'keeps $key unchanged when the Pub/Sub acknowledgement fails after a message succeeds',
    async ({ source, key }) => {
      const { deps, state } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [{ messageKey: `${source}:m1`, outcome: 'ignored' }],
            triageUsages: [],
          }),
        },
      });
      deps.pushSubscription.acknowledge.mockRejectedValue(
        new Error('ack failed'),
      );
      if (source === 'gmail') {
        deps.gmailApi.getMessage.mockResolvedValue(gmailResource('m1'));
        const useCase = new ServeInboundMessagesUseCase(deps);
        await expect(
          useCase.handleGmailDeliveries([
            delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
          ]),
        ).rejects.toThrow();
      } else {
        state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
        const useCase = new ServeInboundMessagesUseCase(deps);
        await expect(
          useCase.handleChatDeliveries([chatDelivery('m1')]),
        ).rejects.toThrow();
      }
      expect(state.state[key]).toBe('2026-12-12T23:59:00Z');
    },
  );

  it('advances the Gmail history cursor when a failure-free cycle has no deferred message', async () => {
    const { deps, state } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
          triageUsages: [],
        }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(state.state.gmailHistoryId).toBe('h1');
    expect(state.state.gmailLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
  });

  it('writes only existing persisted state fields while recording success', async () => {
    const { deps, state } = dependencies();
    const persistedStateKeys = Object.keys(state.state);
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    const writtenKeys = state.changes.flatMap((change) => Object.keys(change));
    expect(writtenKeys.every((key) => persistedStateKeys.includes(key))).toBe(
      true,
    );
  });

  it.each([
    { source: 'gmail', key: 'gmailLastSuccessAtIso' as const, calls: 1 },
    { source: 'chat', key: 'chatLastSuccessAtIso' as const, calls: 2 },
  ] as const)(
    'records $key once per successful $source outcome in one batch',
    async ({ source, key, calls }) => {
      const clockIso = '2026-12-13T00:01:00Z';
      const { deps, state } = dependencies({
        clock: { nowIso: jest.fn().mockReturnValue(clockIso) },
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [
              { messageKey: `${source}:m1`, outcome: 'ignored' },
              { messageKey: `${source}:m2`, outcome: 'ignored' },
            ],
            triageUsages: [],
          }),
        },
      });
      if (source === 'gmail') {
        deps.gmailApi.getMessage.mockImplementation((id: string) =>
          Promise.resolve(gmailResource(id)),
        );
        deps.gmailApi.listHistoryMessageIds.mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1', 'm2'],
          otherMessageIds: [],
        });
        const useCase = new ServeInboundMessagesUseCase(deps);
        await useCase.handleGmailDeliveries([
          delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
        ]);
      } else {
        const useCase = new ServeInboundMessagesUseCase(deps);
        await useCase.handleChatDeliveries([
          chatDelivery('m1'),
          chatDelivery('m2'),
        ]);
      }
      expect(deps.processMessages.execute).toHaveBeenCalledTimes(calls);
      expect(state.state[key]).toBe(clockIso);
    },
  );

  it('records listing and sweep timestamps after a failure-free listed Gmail cycle', async () => {
    const { deps, state } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        currentHistoryId: jest.fn().mockResolvedValue('h-listed'),
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-listed',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(gmailResource('m1')),
      },
    });
    Object.assign(state.state, {
      gmailHistoryId: null,
      gmailMessagesListedAtIso: null,
      lastSweepAtIso: null,
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-listed' }),
    ]);
    await useCase.sweepGmail();

    expect(state.state.gmailMessagesListedAtIso).toBe('2026-12-13T00:01:00Z');
    expect(state.state.lastSweepAtIso).toBe('2026-12-13T00:01:00Z');
    expect(
      state.changes.some((change) => change.gmailMessagesListedAtIso === null),
    ).toBe(false);
    expect(state.changes.some((change) => change.lastSweepAtIso === null)).toBe(
      false,
    );
  });

  it('keeps gmailMessagesListedAtIso and lastSweepAtIso when a Gmail cycle is deferred by the search rate limit', async () => {
    const { deps, state } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [
            {
              messageKey: 'gmail:m1',
              outcome: 'searchRateLimited',
              reason: 'quota',
              resetAtEpochSeconds: null,
            },
          ],
          triageUsages: [],
        }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        currentHistoryId: jest.fn().mockResolvedValue('h-listed'),
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h-listed',
          messageIds: ['m1'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockResolvedValue(gmailResource('m1')),
      },
    });
    const earlierIso = '2026-12-13T00:00:00Z';
    Object.assign(state.state, {
      gmailHistoryId: null,
      gmailMessagesListedAtIso: earlierIso,
      lastSweepAtIso: earlierIso,
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h-listed' }),
    ]);
    await useCase.sweepGmail();

    expect(state.state.gmailMessagesListedAtIso).toBe(earlierIso);
    expect(state.state.lastSweepAtIso).toBe(earlierIso);
    expect(state.state.gmailHistoryId).toBe('h-listed');
  });

  it.each(['gmail', 'chat'] as const)(
    'records success mid-cycle after a failed %s cycle without raising a stall',
    async (source) => {
      const failed = {
        outcomes: [
          {
            messageKey: `${source}:m1`,
            outcome: 'failed' as const,
            reason: 'test failure',
          },
        ],
        triageUsages: [],
      };
      const processing = deferred<{
        outcomes: InboundMessageOutcome[];
        triageUsages: [];
      }>();
      const { deps, state } = dependencies({
        config:
          source === 'gmail'
            ? {
                ...config,
                gmail: {
                  ...config.gmail,
                  consumedCodeNotice: {
                    subjectIncludesAny: ['subject'],
                    labelName: 'consumed',
                    waitMinutes: 0,
                  },
                },
              }
            : config,
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest
            .fn()
            .mockImplementationOnce(
              (input: ProcessInputWithSuccessCallback) => {
                input.onMessageSucceeded?.(`${source}:m1`);
                return Promise.resolve(failed);
              },
            )
            .mockImplementationOnce(
              (input: ProcessInputWithSuccessCallback) => {
                input.onMessageSucceeded?.(`${source}:m1`);
                return Promise.resolve({
                  outcomes: [
                    { messageKey: `${source}:m1`, outcome: 'ignored' as const },
                  ],
                  triageUsages: [],
                });
              },
            )
            .mockImplementationOnce(
              (input: ProcessInputWithSuccessCallback) => {
                input.onMessageSucceeded?.(`${source}:m2`);
                return processing.promise;
              },
            ),
        },
      });
      state.state[
        source === 'gmail' ? 'chatLastSuccessAtIso' : 'gmailLastSuccessAtIso'
      ] = '2026-12-13T00:19:00Z';
      const useCase = new ServeInboundMessagesUseCase(deps);
      const deliver = (historyId: string, messageId: string) =>
        source === 'gmail'
          ? useCase.handleGmailDeliveries([
              delivery({
                emailAddress: 'user@example.com',
                historyId,
              }),
            ])
          : useCase.handleChatDeliveries([chatDelivery(messageId)]);
      if (source === 'gmail')
        deps.gmailApi.getMessage.mockImplementation((id: string) =>
          Promise.resolve(gmailResource(id)),
        );
      else state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';

      await expect(deliver('h1', 'm1')).rejects.toThrow();
      deps.clock.nowIso.mockReturnValue('2026-12-13T00:10:00Z');
      if (source === 'gmail') {
        state.state.consumedCodeHolds = [
          { messageId: 'm1', dueAtIso: '2026-12-13T00:00:00Z' },
        ];
        deps.gmailApi.listHistoryMessageIds.mockResolvedValueOnce({
          kind: 'ok',
          historyId: 'h2',
          messageIds: ['m2'],
          otherMessageIds: [],
        });
      }
      const laterCycle =
        source === 'gmail'
          ? deliver('h2', 'm2')
          : useCase.handleChatDeliveries([
              chatDelivery('m1'),
              chatDelivery('m2'),
            ]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe('2026-12-13T00:10:00Z');
      deps.clock.nowIso.mockReturnValue('2026-12-13T00:20:00Z');
      await useCase.checkStalls();
      expect(deps.stallIssueRepository.createStallIssue).not.toHaveBeenCalled();
      deps.clock.nowIso.mockReturnValue('2026-12-13T00:10:00Z');
      processing.resolve({
        outcomes: [{ messageKey: `${source}:m2`, outcome: 'ignored' }],
        triageUsages: [],
      });
      await laterCycle;
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe('2026-12-13T00:10:00Z');

      const nextProcessing = deferred<{
        outcomes: InboundMessageOutcome[];
        triageUsages: [];
      }>();
      deps.processMessages.execute.mockImplementationOnce(
        (input: ProcessInputWithSuccessCallback) => {
          input.onMessageSucceeded?.(`${source}:m3`);
          return nextProcessing.promise;
        },
      );
      deps.clock.nowIso.mockReturnValue('2026-12-13T00:20:00Z');
      const nextCycle = deliver('h3', 'm3');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe('2026-12-13T00:20:00Z');
      nextProcessing.resolve({ outcomes: [], triageUsages: [] });
      await nextCycle;
    },
  );

  it('does not record a Chat success callback after an earlier execute failed in the same cycle', async () => {
    const processing = deferred<{
      outcomes: InboundMessageOutcome[];
      triageUsages: [];
    }>();
    const { deps, state } = dependencies({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest
          .fn()
          .mockImplementationOnce((input: ProcessInputWithSuccessCallback) => {
            input.onMessageSucceeded?.('chat:m1');
            return Promise.resolve({
              outcomes: [
                {
                  messageKey: 'chat:m1',
                  outcome: 'failed' as const,
                  reason: 'test failure',
                },
              ],
              triageUsages: [],
            });
          })
          .mockImplementationOnce((input: ProcessInputWithSuccessCallback) => {
            input.onMessageSucceeded?.('chat:m2');
            return processing.promise;
          }),
      },
    });
    state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
    const useCase = new ServeInboundMessagesUseCase(deps);
    const cycle = useCase.handleChatDeliveries([
      chatDelivery('m1'),
      chatDelivery('m2'),
    ]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(state.state.chatLastSuccessAtIso).toBe('2026-12-12T23:59:00Z');
    processing.resolve({
      outcomes: [{ messageKey: 'chat:m2', outcome: 'ignored' }],
      triageUsages: [],
    });
    await expect(cycle).rejects.toThrow();
    expect(state.state.chatLastSuccessAtIso).toBe('2026-12-12T23:59:00Z');
  });

  it.each(['gmail', 'chat'] as const)(
    'does not write state when a dry-run %s execute throws',
    async (source) => {
      const { deps, state } = dependencies({
        dryRun: true,
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockRejectedValue(new Error('processing failed')),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      if (source === 'gmail') {
        deps.gmailApi.getMessage.mockResolvedValue(gmailResource('m1'));
        await expect(
          useCase.handleGmailDeliveries([
            delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
          ]),
        ).rejects.toThrow();
      } else {
        state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
        await expect(
          useCase.handleChatDeliveries([chatDelivery('m1')]),
        ).rejects.toThrow();
      }
      expect(state.changes).toEqual([]);
    },
  );

  it.each([
    {
      name: 'failed outcome',
      outcome: 'failed' as const,
      throws: false,
      gmailLabelFailure: false,
    },
    {
      name: 'unjudged outcome',
      outcome: 'unjudged' as const,
      throws: false,
      gmailLabelFailure: false,
    },
    {
      name: 'processing exception',
      outcome: 'ignored' as const,
      throws: true,
      gmailLabelFailure: false,
    },
    {
      name: 'failed Gmail label operation',
      outcome: 'ignored' as const,
      throws: false,
      gmailLabelFailure: true,
    },
  ])(
    'does not record success after a $name until the next failure-free cycle',
    async ({ outcome, throws, gmailLabelFailure }) => {
      const { deps, state } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest
            .fn()
            .mockImplementationOnce(() => {
              if (throws) throw new Error('processing failed');
              return {
                outcomes: [
                  { messageKey: 'gmail:m1', outcome, reason: 'test failure' },
                ],
                triageUsages: [],
              };
            })
            .mockResolvedValueOnce({
              outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
              triageUsages: [],
            }),
        },
        gmailApi: {
          ...dependencies().deps.gmailApi,
          addLabel: gmailLabelFailure
            ? jest
                .fn()
                .mockRejectedValueOnce(new Error('label write failed'))
                .mockResolvedValue(undefined)
            : jest.fn(),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      await expect(
        useCase.handleGmailDeliveries([
          delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
        ]),
      ).rejects.toThrow();
      await useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h2' }),
      ]);
      expect(state.state.gmailLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
    },
  );

  it.each([
    { source: 'gmail', key: 'gmailLastSuccessAtIso' as const },
    { source: 'chat', key: 'chatLastSuccessAtIso' as const },
  ] as const)(
    'keeps $key unchanged when $source fails in every cycle',
    async ({ source, key }) => {
      const { deps, state } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [
              {
                messageKey: `${source}:m1`,
                outcome: 'failed',
                reason: 'test failure',
              },
            ],
            triageUsages: [],
          }),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (source === 'gmail') {
          state.state.gmailHistoryId = 'h0';
          deps.gmailApi.getMessage.mockResolvedValue(gmailResource('m1'));
          await expect(
            useCase.handleGmailDeliveries([
              delivery({
                emailAddress: 'user@example.com',
                historyId: `h${attempt + 1}`,
              }),
            ]),
          ).rejects.toThrow();
        } else {
          await expect(
            useCase.handleChatDeliveries([chatDelivery('m1')]),
          ).rejects.toThrow();
        }
      }
      expect(state.state[key]).toBe('2026-12-12T23:59:00Z');
    },
  );

  it.each([
    { source: 'gmail', wait: 'new-task cap' },
    { source: 'chat', wait: 'new-task cap' },
  ])(
    'records no success time and no Gmail history change when the $wait defers the only message for $source',
    async ({ source }) => {
      const { deps, state } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [{ messageKey: `${source}:m1`, outcome: 'rateLimited' }],
            triageUsages: [],
          }),
        },
        project: {
          projectCode: 'example',
          taskRepository: 'example/tasks',
          projectUrl: 'https://github.com/users/example/projects/7',
          criteriaFilePath: '/tmp/criteria',
          skipLabelIds: [],
          newTaskLabelNames: [],
          newTaskLabelRules: [],
          maxNewTasksPer10Minutes: 1,
        },
      });
      state.state.recentNewTaskCreatedAtIso = ['2026-12-13T00:00:30Z'];
      const useCase = new ServeInboundMessagesUseCase(deps);
      if (source === 'gmail')
        await useCase.handleGmailDeliveries([
          delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
        ]);
      else await useCase.handleChatDeliveries([chatDelivery('m1')]);
      expect(deps.processMessages.execute).toHaveBeenCalledTimes(1);
      expect(
        successWrites(
          state,
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso',
        ),
      ).toEqual([]);
      expect(state.state.gmailHistoryId).toBe('h0');
    },
  );

  it.each([
    { source: 'gmail', key: 'gmailLastSuccessAtIso' as const },
    { source: 'chat', key: 'chatLastSuccessAtIso' as const },
  ])(
    'records $key at the held cycle time without moving Gmail history when the search limit is active before processing $source',
    async ({ source, key }) => {
      const resetAtEpochSeconds = Date.parse('2026-12-13T00:03:00Z') / 1000;
      const { deps, state } = dependencies({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest
            .fn()
            .mockResolvedValueOnce({
              outcomes: [
                {
                  messageKey: `${source}:m1`,
                  outcome: 'searchRateLimited',
                  reason: 'quota',
                  resetAtEpochSeconds,
                },
              ],
              triageUsages: [],
            })
            .mockResolvedValue({
              outcomes: [{ messageKey: `${source}:m1`, outcome: 'ignored' }],
              triageUsages: [],
            }),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      if (source === 'gmail') {
        deps.gmailApi.getMessage.mockResolvedValue(gmailResource('m1'));
        await useCase.handleGmailDeliveries([
          delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
        ]);
      } else {
        state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
        await useCase.handleChatDeliveries([chatDelivery('m1')]);
      }
      const successTimeAfterDeferredCycle = state.state[key];
      const historyAfterDeferredCycle = state.state.gmailHistoryId;
      deps.processMessages.execute.mockClear();
      deps.clock.nowIso.mockReturnValue('2026-12-13T00:02:00Z');
      if (source === 'gmail')
        await useCase.handleGmailDeliveries([
          delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
        ]);
      else await useCase.handleChatDeliveries([chatDelivery('m1')]);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
      expect(successTimeAfterDeferredCycle).not.toBe('2026-12-13T00:02:00Z');
      expect(state.state[key]).toBe('2026-12-13T00:02:00Z');
      expect(state.state.gmailHistoryId).toBe(historyAfterDeferredCycle);
    },
  );
});

describe('ServeInboundMessagesUseCase zero-delivery cycle under a wait', () => {
  const now = '2026-12-13T00:01:00Z';
  const searchRateLimitedOutcome = (source: 'gmail' | 'chat') => ({
    isProcessed: jest.fn().mockResolvedValue(false),
    execute: jest.fn().mockResolvedValue({
      outcomes: [
        {
          messageKey: `${source}:m1`,
          outcome: 'searchRateLimited',
          reason: 'gh search failed with exit code 1: API rate limit exceeded',
          resetAtEpochSeconds: null,
        },
      ],
      triageUsages: [],
    }),
  });
  const fullNewTaskCap = (state: { state: InboundServeState }) => {
    state.state.recentNewTaskCreatedAtIso = [
      '2026-12-12T23:59:00Z',
      '2026-12-13T00:00:30Z',
    ];
  };
  const cycle = (
    useCase: ServeInboundMessagesUseCase,
    source: 'gmail' | 'chat',
    deliveries: number,
  ) => {
    if (source === 'gmail')
      return useCase.handleGmailDeliveries(
        Array.from({ length: deliveries }, (_, index) =>
          delivery(
            { emailAddress: 'user@example.com', historyId: `h${index + 1}` },
            `ack-${index + 1}`,
          ),
        ),
      );
    return useCase.handleChatDeliveries(
      Array.from({ length: deliveries }, (_, index) =>
        chatDelivery(`m${index + 1}`),
      ),
    );
  };

  it.each([
    { source: 'gmail', key: 'gmailLastSuccessAtIso' },
    { source: 'chat', key: 'chatLastSuccessAtIso' },
  ] as const)(
    'records $key without processing when triage is unavailable and nothing is delivered',
    async ({ source, key }) => {
      const { deps, state, logs } = dependencies({
        triageAvailability: jest.fn().mockReturnValue(false),
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      await cycle(useCase, source, 0);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
      expect(state.state[key]).toBe(now);
      expect(logs.some((line) => /holding/.test(line))).toBe(false);
    },
  );

  it.each([
    { source: 'gmail', key: 'gmailLastSuccessAtIso' },
    { source: 'chat', key: 'chatLastSuccessAtIso' },
  ] as const)(
    'records $key without processing when the new-task cap is full and nothing is delivered',
    async ({ source, key }) => {
      const { deps, state, logs } = dependencies({
        project: { ...dependencies().deps.project, maxNewTasksPer10Minutes: 2 },
      });
      fullNewTaskCap(state);
      const useCase = new ServeInboundMessagesUseCase(deps);
      await cycle(useCase, source, 0);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
      expect(state.state[key]).toBe(now);
      expect(logs.some((line) => /holding/.test(line))).toBe(false);
    },
  );

  it.each([
    { source: 'gmail', key: 'gmailLastSuccessAtIso' },
    { source: 'chat', key: 'chatLastSuccessAtIso' },
  ] as const)(
    'records $key while a search-rate-limited delivery from a delivery cycle is the only unprocessed one',
    async ({ source, key }) => {
      const { deps, state, logs } = dependencies({
        processMessages: searchRateLimitedOutcome(source),
        gmailApi: {
          ...dependencies().deps.gmailApi,
          getMessage: jest.fn().mockResolvedValue(gmailResource('m1')),
        },
      });
      deps.processMessages.execute
        .mockResolvedValueOnce({
          outcomes: [
            {
              messageKey: `${source}:m1`,
              outcome: 'searchRateLimited',
              reason:
                'gh search failed with exit code 1: API rate limit exceeded',
              resetAtEpochSeconds: null,
            },
          ],
          triageUsages: [],
        })
        .mockResolvedValue({
          outcomes: [{ messageKey: `${source}:m1`, outcome: 'ignored' }],
          triageUsages: [],
        });
      state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
      const useCase = new ServeInboundMessagesUseCase(deps);
      await cycle(useCase, source, 1);
      const laterNow = '2026-12-13T00:01:30Z';
      deps.clock.nowIso.mockReturnValue(laterNow);
      expect(useCase.searchRateLimitWaitMilliseconds()).toBeGreaterThan(0);
      deps.processMessages.execute.mockClear();
      const logsBefore = logs.length;
      await cycle(useCase, source, 0);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
      expect(state.state[key]).toBe(laterNow);
      expect(logs.slice(logsBefore).some((line) => /holding/.test(line))).toBe(
        false,
      );

      deps.clock.nowIso.mockReturnValue('2026-12-13T00:10:00Z');
      await cycle(useCase, source, 1);
      deps.clock.nowIso.mockReturnValue('2026-12-13T00:10:30Z');
      await cycle(useCase, source, 0);
      expect(state.state[key]).toBe('2026-12-13T00:10:30Z');
    },
  );

  it.each(['gmail', 'chat'] as const)(
    'does not release a held %s delivery when an unrelated delivery is acknowledged',
    async (source) => {
      const heldGmailData = {
        emailAddress: 'user@example.com',
        historyId: 'h-held',
      };
      const heldChatData = {
        message: {
          name: 'm-held',
          sender: { name: 'users/2' },
          createTime: '2026-12-13T00:02:00Z',
          text: 'message',
        },
      };
      const unrelatedGmailData = {
        emailAddress: 'user@example.com',
        historyId: 'h-unrelated',
      };
      const { deps, state, acked } = dependencies({
        triageAvailability: jest.fn().mockReturnValue(false),
        gmailApi: {
          ...dependencies().deps.gmailApi,
          getMessage: jest.fn().mockResolvedValue(gmailResource('m1')),
        },
      });
      state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
      const useCase = new ServeInboundMessagesUseCase(deps);

      await (source === 'gmail'
        ? useCase.handleGmailDeliveries([delivery(heldGmailData, 'ack-held')])
        : useCase.handleChatDeliveries([chatDelivery('m-held')]));
      deps.triageAvailability.mockReturnValue(true);
      if (source === 'chat') {
        deps.processMessages.execute.mockResolvedValueOnce({
          outcomes: [{ messageKey: 'chat:m-unrelated', outcome: 'ignored' }],
          triageUsages: [],
        });
      }
      await (source === 'gmail'
        ? useCase.handleGmailDeliveries([
            delivery(unrelatedGmailData, 'ack-unrelated'),
          ])
        : useCase.handleChatDeliveries([chatDelivery('m-unrelated')]));
      expect(acked).toEqual([
        source === 'gmail' ? 'ack-unrelated' : 'ack-m-unrelated',
      ]);

      const successTimeAfterUnrelatedDelivery =
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ];
      deps.processMessages.execute.mockClear();
      deps.clock.nowIso.mockReturnValue('2026-12-13T00:01:30Z');
      await cycle(useCase, source, 0);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe(successTimeAfterUnrelatedDelivery);

      if (source === 'chat') {
        deps.processMessages.execute.mockResolvedValueOnce({
          outcomes: [{ messageKey: 'chat:m-held', outcome: 'ignored' }],
          triageUsages: [],
        });
      }
      await (source === 'gmail'
        ? useCase.handleGmailDeliveries([
            delivery(heldGmailData, 'ack-held-redelivery'),
          ])
        : useCase.handleChatDeliveries([
            delivery(heldChatData, 'ack-held-redelivery'),
          ]));
      expect(acked).toEqual([
        source === 'gmail' ? 'ack-unrelated' : 'ack-m-unrelated',
        'ack-held-redelivery',
      ]);
      deps.clock.nowIso.mockReturnValue('2026-12-13T00:02:00Z');
      await cycle(useCase, source, 0);
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe('2026-12-13T00:02:00Z');
    },
  );

  it.each(['gmail', 'chat'] as const)(
    'records success again after a held %s delivery is processed',
    async (source) => {
      const { deps, state, logs, acked } = dependencies({
        triageAvailability: jest.fn().mockReturnValue(false),
      });
      state.state.chatBaselineAtIso = '2026-12-12T23:00:00Z';
      const useCase = new ServeInboundMessagesUseCase(deps);
      await cycle(useCase, source, 1);
      const successTimeBeforeEmptyCycle =
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ];
      deps.triageAvailability.mockReturnValue(true);
      deps.processMessages.execute.mockClear();
      const logsBefore = logs.length;
      await cycle(useCase, source, 0);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe(successTimeBeforeEmptyCycle);
      expect(logs.slice(logsBefore)).toEqual([]);

      await cycle(useCase, source, 1);
      expect(deps.processMessages.execute).toHaveBeenCalledTimes(1);
      expect(acked).toEqual([source === 'gmail' ? 'ack-1' : 'ack-m1']);
      deps.clock.nowIso.mockReturnValue('2026-12-13T00:02:00Z');
      await cycle(useCase, source, 0);
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe('2026-12-13T00:02:00Z');
    },
  );

  it.each(['gmail', 'chat'] as const)(
    'preserves pending %s delivery gating across a use-case restart',
    async (source) => {
      const { deps, state } = dependencies({
        project: { ...dependencies().deps.project, maxNewTasksPer10Minutes: 2 },
      });
      fullNewTaskCap(state);
      const firstUseCase = new ServeInboundMessagesUseCase(deps);
      await cycle(firstUseCase, source, 1);
      deps.processMessages.execute.mockClear();

      const restartedUseCase = new ServeInboundMessagesUseCase(deps);
      await cycle(restartedUseCase, source, 0);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe('2026-12-13T00:01:00Z');

      state.state.recentNewTaskCreatedAtIso = [];
      await cycle(restartedUseCase, source, 0);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe('2026-12-13T00:01:00Z');
    },
  );

  it.each(['gmail', 'chat'] as const)(
    'records success for an empty %s cycle while the new-task cap is full after a delivery',
    async (source) => {
      const { deps, state } = dependencies({
        project: { ...dependencies().deps.project, maxNewTasksPer10Minutes: 2 },
      });
      fullNewTaskCap(state);
      const useCase = new ServeInboundMessagesUseCase(deps);
      await cycle(useCase, source, 1);
      deps.processMessages.execute.mockClear();
      await cycle(useCase, source, 0);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
      expect(
        state.state[
          source === 'gmail' ? 'gmailLastSuccessAtIso' : 'chatLastSuccessAtIso'
        ],
      ).toBe('2026-12-13T00:01:00Z');
    },
  );

  it('records Gmail success after a held sweep when the cap wait closes', async () => {
    const { deps, state } = dependencies({
      project: { ...dependencies().deps.project, maxNewTasksPer10Minutes: 2 },
    });
    fullNewTaskCap(state);
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.sweepGmail();
    state.state.recentNewTaskCreatedAtIso = [];
    await cycle(useCase, 'gmail', 0);
    expect(state.state.gmailLastSuccessAtIso).toBe(now);
  });

  it.each(['gmail', 'chat'] as const)(
    'does not write state for a dry-run empty %s cycle under a wait',
    async (source) => {
      const { deps, state } = dependencies({
        dryRun: true,
        triageAvailability: jest.fn().mockReturnValue(false),
      });
      const useCase = new ServeInboundMessagesUseCase(deps);
      await cycle(useCase, source, 0);
      expect(state.changes).toEqual([]);
      expect(deps.processMessages.execute).not.toHaveBeenCalled();
    },
  );

  it('runs a Gmail sweep while the new-task cap is full and records its success', async () => {
    const { deps, state, logs } = dependencies({
      project: { ...dependencies().deps.project, maxNewTasksPer10Minutes: 2 },
    });
    fullNewTaskCap(state);
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.sweepGmail();
    expect(deps.processMessages.execute).toHaveBeenCalledTimes(1);
    expect(state.state.gmailLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
    expect(logs.some((line) => /serve holding/.test(line))).toBe(false);
  });

  it('keeps holding a cycle that has deliveries while triage is unavailable', async () => {
    const { deps, state, logs } = dependencies({
      triageAvailability: jest.fn().mockReturnValue(false),
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await cycle(useCase, 'chat', 1);
    expect(deps.processMessages.execute).not.toHaveBeenCalled();
    expect(state.state.chatLastSuccessAtIso).toBe('2026-12-12T23:59:00Z');
    expect(logs).toEqual([
      'inbound triage is unavailable; messages are left pending',
    ]);
  });
});
