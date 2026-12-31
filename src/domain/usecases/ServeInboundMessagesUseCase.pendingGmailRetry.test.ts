import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import type { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import {
  stallIssueBody,
  stallIssueTitle,
} from '../services/inboundMessage/inboundStallDetection';

type PendingRetry = { messageId: string; firstFailedAtIso: string };
type TestState = InboundServeState & { gmailPendingRetries?: PendingRetry[] };

const config: InboundServeConfig = {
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
};

const baseState = (): TestState => ({
  serviceStartedAtIso: '2026-12-12T23:00:00Z',
  gmailHistoryId: 'h0',
  gmailLastSuccessAtIso: '2026-12-13T00:00:00Z',
  gmailMessagesListedAtIso: '2026-12-13T00:00:00Z',
  chatLastSuccessAtIso: '2026-12-13T00:00:00Z',
  gmailWatchExpiresAtIso: null,
  chatSubscriptionName: null,
  chatSubscriptionExpiresAtIso: null,
  lastSweepAtIso: null,
  chatBaselineAtIso: null,
  recentNewTaskCreatedAtIso: [],
});

const gmailResource = (
  id: string,
  labelIds: string[] = [],
): GmailMessageResource => ({
  id,
  threadId: `thread-${id}`,
  internalDate: String(Date.parse('2026-12-13T00:00:00Z')),
  labelIds,
  payload: {
    headers: [
      { name: 'From', value: 'sender@example.com' },
      { name: 'Subject', value: 'subject' },
    ],
    mimeType: 'text/plain',
    body: { data: Buffer.from('body').toString('base64url') },
  },
});

const delivery = (): InboundPushDelivery => ({
  ackId: 'ack-1',
  publishTimeIso: '2026-12-13T00:00:00Z',
  attributes: {},
  dataBase64: Buffer.from(
    JSON.stringify({ emailAddress: 'user@example.com', historyId: 'h1' }),
  ).toString('base64'),
});

const noSkipLabelIds: string[] = [];

const makeDeps = () => {
  const state = baseState();
  const logs: string[] = [];
  const processMessages = {
    isProcessed: jest.fn().mockResolvedValue(false),
    execute: jest.fn().mockResolvedValue({
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
      triageUsages: [],
    }),
  };
  const gmailApi = {
    listHistoryMessageIds: jest.fn().mockResolvedValue({
      kind: 'ok',
      historyId: 'h1',
      messageIds: ['m1'],
      otherMessageIds: [],
    }),
    listMessageIdsSince: jest.fn().mockResolvedValue([]),
    findThreadIdByRfcMessageId: jest.fn(async () => null),
    currentHistoryId: jest.fn().mockResolvedValue('h1'),
    getMessage: jest
      .fn()
      .mockImplementation(async (id: string) => gmailResource(id)),
    ensureLabelIds: jest.fn().mockResolvedValue({}),
    addLabel: jest.fn().mockResolvedValue(undefined),
    renewWatch: jest
      .fn()
      .mockResolvedValue({ expiresAtIso: '2026-12-14T00:00:00Z' }),
  };
  const deps = {
    processMessages,
    project: {
      projectCode: 'example',
      taskRepository: 'example/tasks',
      projectUrl: 'https://github.com/users/example/projects/7',
      criteriaFilePath: '/tmp/criteria',
      skipLabelIds: noSkipLabelIds,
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
    gmailApi,
    chatSubscriptionApi: {
      ensureSubscription: jest.fn().mockResolvedValue({
        name: 'chat',
        expireTimeIso: '2026-12-14T00:00:00Z',
      }),
    },
    stateRepository: {
      load: () => state,
      update: (change: (current: TestState) => Partial<TestState>) =>
        Object.assign(state, change(state)),
    },
    stallIssueRepository: {
      findOpenStallIssueUrl: jest.fn().mockResolvedValue(null),
      createStallIssue: jest
        .fn()
        .mockResolvedValue('https://example.invalid/stall'),
    },
    logWriter: { write: jest.fn((line: string) => logs.push(line)) },
    clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T00:01:00Z') },
    recordIngestResult: jest.fn().mockResolvedValue(undefined),
    pendingIngestRecordRepository: {
      load: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockResolvedValue(undefined),
    },
    dryRun: false,
  };
  return { state, logs, processMessages, gmailApi, deps };
};

const setup = (
  overrides: Partial<ReturnType<typeof makeDeps>['deps']> = {},
) => {
  const base = makeDeps();
  const deps = { ...base.deps, ...overrides };
  return {
    deps,
    state: base.state,
    logs: base.logs,
    processMessages: deps.processMessages,
    gmailApi: deps.gmailApi,
    stallIssueRepository: deps.stallIssueRepository,
  };
};

describe('ServeInboundMessagesUseCase pending Gmail retries', () => {
  it.each([
    ['failed', 'triage failed'],
    ['unjudged', 'no judgement'],
  ] as const)(
    'advances the cursor and records a %s message for retry',
    async (outcome, reason) => {
      const test = setup({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [{ messageKey: 'gmail:m1', outcome, reason }],
            triageUsages: [],
          }),
        },
      });
      const useCase = new ServeInboundMessagesUseCase(test.deps);
      await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow(
        'triage failed for message gmail:m1',
      );
      expect(test.state.gmailHistoryId).toBe('h1');
      expect(test.state.gmailLastSuccessAtIso).toBe('2026-12-13T00:00:00Z');
      expect(test.state.gmailPendingRetries).toEqual([
        { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
      ]);
      expect(test.logs.join('\n')).toContain(`"outcome":"${outcome}"`);
    },
  );

  it('retries pending failures until success and preserves the first failure time', async () => {
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest
        .fn()
        .mockResolvedValueOnce({
          outcomes: [
            { messageKey: 'gmail:m1', outcome: 'failed', reason: 'boom' },
          ],
          triageUsages: [],
        })
        .mockResolvedValueOnce({
          outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
          triageUsages: [],
        }),
    };
    const test = setup({
      processMessages,
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }),
      },
    });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ];
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.sweepGmail()).rejects.toThrow(
      'triage failed for message gmail:m1',
    );
    expect(test.state.gmailPendingRetries).toEqual([
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ]);
    await useCase.sweepGmail();
    expect(test.gmailApi.getMessage).toHaveBeenCalledWith('m1');
    expect(test.processMessages.execute).toHaveBeenCalledTimes(2);
    expect(test.state.gmailPendingRetries).toEqual([]);
  });

  it('removes a processed pending retry and still applies its owed Gmail label', async () => {
    const test = setup({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn(
          async (input: {
            onAlreadyProcessed?: (key: string) => void | Promise<void>;
          }) => {
            await input.onAlreadyProcessed?.('gmail:m1');
            return { outcomes: [], triageUsages: [] };
          },
        ),
      },
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }),
        ensureLabelIds: jest
          .fn()
          .mockResolvedValue({ 'no-action': 'label-no-action' }),
      },
    });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ];
    test.state.gmailPendingLabels = [
      {
        messageId: 'm1',
        labelName: 'no-action',
        firstFailedAtIso: '2026-12-13T00:01:00Z',
      },
    ];

    await new ServeInboundMessagesUseCase(test.deps).sweepGmail();

    expect(test.state.gmailPendingRetries).toEqual([]);
    expect(test.logs.filter((line) => line.includes('m1'))).toHaveLength(1);
    expect(test.deps.recordIngestResult).not.toHaveBeenCalled();
    expect(test.gmailApi.addLabel).toHaveBeenCalledWith(
      'm1',
      'label-no-action',
    );
    expect(test.state.gmailPendingLabels).toEqual([]);
  });

  it('records a processed pending retry when its ingest record is missing', async () => {
    const test = setup({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(true),
        execute: jest.fn(
          async (input: {
            onAlreadyProcessed?: (key: string) => void | Promise<void>;
          }) => {
            await input.onAlreadyProcessed?.('gmail:m1');
            return { outcomes: [], triageUsages: [] };
          },
        ),
      },
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }),
      },
    });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ];

    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await useCase.sweepGmail();
    await useCase.sweepGmail();

    expect(test.deps.recordIngestResult).toHaveBeenCalledTimes(1);
    expect(test.deps.recordIngestResult).toHaveBeenCalledWith({
      outcomes: [
        { messageKey: 'gmail:m1', outcome: 'recordedWithoutDestination' },
      ],
      messages: [
        expect.objectContaining({ messageId: 'm1', channel: 'gmail' }),
      ],
      nowIso: '2026-12-13T00:01:00Z',
      markedMessageKey: 'gmail:m1',
      mayAlreadyBeRecorded: true,
    });
    expect(test.state.gmailPendingRetries).toEqual([]);
  });

  it('preserves an existing pending ingest record for a processed retry', async () => {
    const existingRecord = {
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' as const }],
      messages: [gmailResource('m1')],
      nowIso: '2026-12-12T23:59:00Z',
      markedMessageKey: 'gmail:m1',
    };
    const test = setup({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(true),
        execute: jest.fn(
          async (input: {
            onAlreadyProcessed?: (key: string) => void | Promise<void>;
          }) => {
            await input.onAlreadyProcessed?.('gmail:m1');
            return { outcomes: [], triageUsages: [] };
          },
        ),
      },
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }),
      },
      pendingIngestRecordRepository: {
        load: jest.fn().mockResolvedValue([existingRecord]),
        save: jest.fn().mockResolvedValue(undefined),
      },
    });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ];

    await new ServeInboundMessagesUseCase(test.deps).sweepGmail();

    expect(test.deps.recordIngestResult).toHaveBeenCalledTimes(1);
    expect(test.deps.recordIngestResult).toHaveBeenCalledWith({
      ...existingRecord,
      mayAlreadyBeRecorded: true,
    });
    expect(test.deps.recordIngestResult).not.toHaveBeenCalledWith(
      expect.objectContaining({
        outcomes: [
          { messageKey: 'gmail:m1', outcome: 'recordedWithoutDestination' },
        ],
      }),
    );
  });

  it('removes a pending message when its retry is skipped', async () => {
    const test = setup({
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }),
        getMessage: jest.fn().mockResolvedValue(gmailResource('m1', ['skip'])),
      },
      project: { ...setup().deps.project, skipLabelIds: ['skip'] },
    });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ];
    await new ServeInboundMessagesUseCase(test.deps).sweepGmail();
    expect(test.state.gmailPendingRetries).toEqual([]);
    expect(test.processMessages.execute).not.toHaveBeenCalled();
  });

  it('processes new mail while retrying pending mail and excludes the retry from history results', async () => {
    const test = setup({
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1', 'm2'],
        }),
      },
    });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ];
    await new ServeInboundMessagesUseCase(test.deps).handleGmailDeliveries([
      delivery(),
    ]);
    expect(test.gmailApi.listHistoryMessageIds).toHaveBeenCalledWith('h0');
    expect(test.gmailApi.getMessage).toHaveBeenCalledTimes(2);
    expect(test.processMessages.execute).toHaveBeenCalledTimes(1);
    expect(test.processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          expect.objectContaining({ messageId: 'm1' }),
          expect.objectContaining({ messageId: 'm2' }),
        ],
      }),
    );
  });

  it('keeps failed attempts visible and opens a Gmail stall for an old pending failure', async () => {
    const test = setup({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest.fn().mockResolvedValue({
          outcomes: [
            { messageKey: 'gmail:m1', outcome: 'failed', reason: 'boom' },
          ],
          triageUsages: [],
        }),
      },
    });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-12T23:00:00Z' },
    ];
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.sweepGmail()).rejects.toThrow(
      'triage failed for message gmail:m1',
    );
    expect(test.logs.join('\n')).toContain('"outcome":"failed"');
    await useCase.checkStalls();
    expect(test.stallIssueRepository.createStallIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        title: stallIssueTitle(),
        body: stallIssueBody([{ source: 'gmail', lastError: null }]),
      }),
    );
  });

  it('does not open a Gmail stall for a recent pending failure', async () => {
    const test = setup();
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:00:30Z' },
    ];
    await new ServeInboundMessagesUseCase(test.deps).checkStalls();
    expect(
      test.deps.stallIssueRepository.createStallIssue,
    ).not.toHaveBeenCalled();
  });

  it('removes a pending message that is no longer in the mailbox', async () => {
    const test = setup({
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }),
        getMessage: jest.fn().mockResolvedValue(null),
      },
    });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ];
    await new ServeInboundMessagesUseCase(test.deps).sweepGmail();
    expect(test.state.gmailPendingRetries).toEqual([]);
    expect(test.logs.join('\n')).toContain(
      'skipped Gmail message m1: no longer in the mailbox',
    );
  });

  it('does not change state in dry run', async () => {
    const test = setup({ dryRun: true });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ];
    const before = structuredClone(test.state);
    await new ServeInboundMessagesUseCase(test.deps).handleGmailDeliveries([
      delivery(),
    ]);
    expect(test.state).toEqual(before);
    expect(test.deps.recordIngestResult).not.toHaveBeenCalled();
  });

  it.each(['rateLimited', 'searchRateLimited'] as const)(
    'does not advance the cursor or add a %s message to pending retries',
    async (outcome) => {
      const test = setup({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({
            outcomes: [{ messageKey: 'gmail:m1', outcome, reason: 'limited' }],
            triageUsages: [],
          }),
        },
      });
      await new ServeInboundMessagesUseCase(test.deps).handleGmailDeliveries([
        delivery(),
      ]);
      expect(test.state.gmailHistoryId).toBe('h0');
      expect(test.state.gmailPendingRetries ?? []).toEqual([]);
    },
  );
  it('keeps a pending message whose fetch fails, processes new mail, and reports the fetch failure', async () => {
    const test = setup({
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m2'],
          otherMessageIds: [],
        }),
        getMessage: jest.fn().mockImplementation(async (id: string) => {
          if (id === 'm1') throw new Error('network down');
          return gmailResource(id);
        }),
      },
    });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ];
    await expect(
      new ServeInboundMessagesUseCase(test.deps).handleGmailDeliveries([
        delivery(),
      ]),
    ).rejects.toThrow('pending message m1');
    expect(test.processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [expect.objectContaining({ messageId: 'm2' })],
      }),
    );
    expect(test.state.gmailHistoryId).toBe('h1');
    expect(test.state.gmailPendingRetries).toEqual([
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ]);
    expect(test.logs.join('\n')).toContain('network down');
  });

  it('keeps an unfinished pending retry until its own processing succeeds', async () => {
    const test = setup({
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }),
      },
    });
    test.state.gmailPendingRetries = [
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ];
    test.processMessages.execute.mockResolvedValueOnce({
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'failed', reason: 'boom' }],
      triageUsages: [],
    });
    await expect(
      new ServeInboundMessagesUseCase(test.deps).sweepGmail(),
    ).rejects.toThrow('triage failed for message gmail:m1');
    expect(test.state.gmailPendingRetries).toEqual([
      { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
    ]);
  });

  it.each([
    [
      'successful outcome first',
      [
        { messageKey: 'gmail:m1', outcome: 'ignored' },
        { messageKey: 'gmail:m1', outcome: 'failed', reason: 'boom' },
      ],
    ],
    [
      'failed outcome first',
      [
        { messageKey: 'gmail:m1', outcome: 'failed', reason: 'boom' },
        { messageKey: 'gmail:m1', outcome: 'ignored' },
      ],
    ],
  ])(
    'keeps a pending retry when the same message has a successful and failed outcome, with %s',
    async (_order, outcomes) => {
      const test = setup({
        processMessages: {
          isProcessed: jest.fn().mockResolvedValue(false),
          execute: jest.fn().mockResolvedValue({ outcomes, triageUsages: [] }),
        },
        gmailApi: {
          ...setup().gmailApi,
          listHistoryMessageIds: jest
            .fn()
            .mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }),
        },
      });
      test.state.gmailPendingRetries = [
        { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
      ];

      await expect(
        new ServeInboundMessagesUseCase(test.deps).sweepGmail(),
      ).rejects.toThrow('triage failed for message gmail:m1');
      expect(test.state.gmailPendingRetries).toEqual([
        { messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' },
      ]);
    },
  );

  it('applies the outcome label on the redelivered pass when the ingest record persistence failed before labelling', async () => {
    const test = setup({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest
          .fn()
          .mockImplementationOnce(
            async (
              input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
            ) => {
              await input.onBeforeProcessedMark?.('gmail:m1', [
                { messageKey: 'gmail:m1', outcome: 'ignored' },
              ]);
              return {
                outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
                triageUsages: [],
              };
            },
          )
          .mockResolvedValue({ outcomes: [], triageUsages: [] }),
      },
      recordIngestResult: jest
        .fn()
        .mockRejectedValueOnce(new Error('record store unavailable'))
        .mockResolvedValue(undefined),
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
        }),
        ensureLabelIds: jest.fn(async (names: string[]) =>
          Object.fromEntries(names.map((name) => [name, `id-${name}`])),
        ),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow(
      'record store unavailable',
    );
    expect(test.gmailApi.addLabel).not.toHaveBeenCalled();
    expect(test.state.gmailPendingLabels).toEqual([
      expect.objectContaining({ messageId: 'm1', labelName: 'no-action' }),
    ]);
    await useCase.handleGmailDeliveries([delivery()]);
    expect(test.gmailApi.addLabel).toHaveBeenCalledWith('m1', 'id-no-action');
    expect(test.state.gmailPendingLabels).toEqual([]);
  });

  it('keeps the outcome label owed when the process stops after committing the processed key', async () => {
    const test = setup({
      processMessages: {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: jest
          .fn()
          .mockImplementationOnce(
            async (
              input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
            ) => {
              await input.onBeforeProcessedMark?.('gmail:m1', [
                { messageKey: 'gmail:m1', outcome: 'ignored' },
              ]);
              throw new Error('process stopped');
            },
          )
          .mockResolvedValue({ outcomes: [], triageUsages: [] }),
      },
      gmailApi: {
        ...setup().gmailApi,
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
        }),
        ensureLabelIds: jest.fn(async (names: string[]) =>
          Object.fromEntries(names.map((name) => [name, `id-${name}`])),
        ),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow(
      'process stopped',
    );
    expect(test.state.gmailPendingLabels).toEqual([
      expect.objectContaining({ messageId: 'm1', labelName: 'no-action' }),
    ]);
    await useCase.handleGmailDeliveries([delivery()]);
    expect(test.gmailApi.addLabel).toHaveBeenCalledWith('m1', 'id-no-action');
    expect(test.state.gmailPendingLabels).toEqual([]);
  });
});
