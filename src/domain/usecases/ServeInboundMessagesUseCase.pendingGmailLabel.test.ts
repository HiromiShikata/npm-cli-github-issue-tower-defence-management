import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import { inboundOperationCause } from '../services/inboundMessage/inboundOperationError';
import { isAuthFailure } from '../services/inboundMessage/inboundAuthFailure';

type PendingLabel = {
  messageId: string;
  labelName: string;
  firstFailedAtIso: string;
};
type TestState = InboundServeState & { gmailPendingLabels?: PendingLabel[] };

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

const gmailResource = (id: string): GmailMessageResource => ({
  id,
  threadId: `thread-${id}`,
  internalDate: String(Date.parse('2026-12-13T00:00:00Z')),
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

const delivery = (): InboundPushDelivery => ({
  ackId: 'ack-1',
  publishTimeIso: '2026-12-13T00:00:00Z',
  attributes: {},
  dataBase64: Buffer.from(
    JSON.stringify({ emailAddress: 'user@example.com', historyId: 'h1' }),
  ).toString('base64'),
});

const recordedOutcomes = {
  execute: () =>
    Promise.resolve({
      outcomes: [
        {
          messageKey: 'gmail:m1',
          outcome: 'recorded' as const,
          issueUrl: 'https://example.invalid/task/1',
        },
        {
          messageKey: 'gmail:m2',
          outcome: 'recorded' as const,
          issueUrl: 'https://example.invalid/task/2',
        },
      ],
      triageUsages: [],
    }),
};

const failFirstLabelOfM1 = () => {
  let failed = false;
  return jest.fn(async (id: string) => {
    if (id === 'm1' && !failed) {
      failed = true;
      throw new Error('Precondition check failed.');
    }
  });
};

const setEmptyGmailHistory = (test: ReturnType<typeof makeDeps>) => {
  test.gmailApi.listHistoryMessageIds.mockResolvedValue({
    kind: 'ok',
    historyId: 'h2',
    messageIds: [],
    otherMessageIds: [],
  });
};

const authError = () =>
  Object.assign(new Error('Gmail access denied.'), { status: 403 });

const makeDeps = (addLabel: jest.Mock) => {
  const state = baseState();
  const logs: string[] = [];
  const processMessages = {
    isProcessed: jest.fn().mockResolvedValue(false),
    execute: jest.fn(recordedOutcomes.execute),
  };
  const gmailApi = {
    listHistoryMessageIds: jest.fn().mockResolvedValue({
      kind: 'ok',
      historyId: 'h1',
      messageIds: ['m1', 'm2'],
      otherMessageIds: [],
    }),
    listMessageIdsSince: jest.fn().mockResolvedValue([]),
    findThreadIdByRfcMessageId: jest.fn(async () => null),
    currentHistoryId: jest.fn().mockResolvedValue('h1'),
    getMessage: jest
      .fn()
      .mockImplementation(async (id: string) => gmailResource(id)),
    ensureLabelIds: jest.fn().mockResolvedValue({
      recorded: 'L-recorded',
      'no-action': 'L-no-action',
      'new-task': 'L-new-task',
    }),
    addLabel,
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

describe('ServeInboundMessagesUseCase pending Gmail labels', () => {
  it('keeps labeling and logging the other messages when one label fails, then records and surfaces the failure', async () => {
    const addLabel = failFirstLabelOfM1();
    const test = makeDeps(addLabel);
    const useCase = new ServeInboundMessagesUseCase(test.deps);

    await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow(
      'Gmail label failed for 1 message(s): m1',
    );

    expect(addLabel).toHaveBeenCalledWith('m2', 'L-recorded');
    expect(test.state.gmailPendingLabels).toEqual([
      {
        messageId: 'm1',
        labelName: 'recorded',
        firstFailedAtIso: '2026-12-13T00:01:00Z',
      },
    ]);
    const output = test.logs.join('\n');
    expect(output).toContain('"messageId":"m1"');
    expect(output).toContain('"messageId":"m2"');
    expect(output).toContain('"outcome":"recorded"');
    expect(output).toContain('m1');
    expect(output).toContain('L-recorded');
    expect(output).toContain('Precondition check failed.');
  });

  it('retries a recorded label on a later pass without processing the message again', async () => {
    const addLabel = failFirstLabelOfM1();
    const test = makeDeps(addLabel);
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow(
      'Gmail label failed for 1 message(s): m1',
    );

    test.gmailApi.listHistoryMessageIds.mockResolvedValue({
      kind: 'ok',
      historyId: 'h2',
      messageIds: [],
      otherMessageIds: [],
    });
    await expect(useCase.sweepGmail()).resolves.toBeUndefined();

    expect(addLabel).toHaveBeenLastCalledWith('m1', 'L-recorded');
    expect(test.state.gmailPendingLabels).toEqual([]);
    expect(test.processMessages.execute).toHaveBeenCalledTimes(1);
  });

  it('keeps the pending label and surfaces the failure again while Gmail keeps rejecting it', async () => {
    const addLabel = jest.fn(async (id: string) => {
      if (id === 'm1') throw new Error('Precondition check failed.');
    });
    const test = makeDeps(addLabel);
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow(
      'Gmail label failed for 1 message(s): m1',
    );

    test.gmailApi.listHistoryMessageIds.mockResolvedValue({
      kind: 'ok',
      historyId: 'h2',
      messageIds: [],
      otherMessageIds: [],
    });
    await expect(useCase.sweepGmail()).rejects.toThrow(
      'Gmail label failed for 1 message(s): m1',
    );

    expect(test.state.gmailPendingLabels).toEqual([
      {
        messageId: 'm1',
        labelName: 'recorded',
        firstFailedAtIso: '2026-12-13T00:01:00Z',
      },
    ]);
    expect(test.processMessages.execute).toHaveBeenCalledTimes(1);
  });

  it('records an unresolved pending label and continues when ensuring one message label fails', async () => {
    const addLabel = jest.fn();
    const test = makeDeps(addLabel);
    let ensureCalls = 0;
    test.gmailApi.ensureLabelIds.mockImplementation(async () => {
      ensureCalls += 1;
      if (ensureCalls === 1) throw new Error('Label lookup failed.');
      return { recorded: 'L-recorded' };
    });
    const useCase = new ServeInboundMessagesUseCase(test.deps);

    await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow(
      'label ID unresolved',
    );

    expect(addLabel).toHaveBeenCalledWith('m2', 'L-recorded');
    expect(test.state.gmailPendingLabels).toEqual([
      {
        messageId: 'm1',
        labelName: 'recorded',
        firstFailedAtIso: '2026-12-13T00:01:00Z',
      },
    ]);
    expect(test.logs.join('\n')).toContain(
      'message m1 (label recorded, label ID unresolved):',
    );
    expect(test.logs.join('\n')).toContain('Label lookup failed.');
  });

  it('keeps a pending label after retrying a label whose Gmail ID is missing', async () => {
    const test = makeDeps(failFirstLabelOfM1());
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow();

    test.gmailApi.ensureLabelIds.mockResolvedValue({});
    setEmptyGmailHistory(test);
    await expect(useCase.sweepGmail()).rejects.toThrow('label ID unresolved');

    expect(test.state.gmailPendingLabels).toEqual([
      {
        messageId: 'm1',
        labelName: 'recorded',
        firstFailedAtIso: '2026-12-13T00:01:00Z',
      },
    ]);
    expect(test.logs.join('\n')).toContain(
      'message m1 (label recorded, label ID unresolved): Gmail returned no ID for label recorded',
    );
  });

  it('preserves an addLabel authentication failure on the first-time path', async () => {
    const test = makeDeps(jest.fn().mockRejectedValue(authError()));
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    let thrown: unknown;
    try {
      await useCase.handleGmailDeliveries([delivery()]);
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeDefined();
    expect(isAuthFailure(inboundOperationCause(thrown))).toBe(true);
  });

  it('preserves an ensureLabelIds authentication failure on the first-time path', async () => {
    const test = makeDeps(jest.fn());
    let ensureCalls = 0;
    test.gmailApi.ensureLabelIds.mockImplementation(async () => {
      ensureCalls += 1;
      if (ensureCalls === 1) throw authError();
      return { recorded: 'L-recorded' };
    });
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    let thrown: unknown;
    try {
      await useCase.handleGmailDeliveries([delivery()]);
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeDefined();
    expect(isAuthFailure(inboundOperationCause(thrown))).toBe(true);
  });

  it('preserves an addLabel authentication failure on the retry path', async () => {
    const addLabel = jest
      .fn()
      .mockRejectedValueOnce(new Error('Initial label failure.'))
      .mockRejectedValue(authError());
    const test = makeDeps(addLabel);
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow();

    setEmptyGmailHistory(test);
    let thrown: unknown;
    try {
      await useCase.sweepGmail();
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeDefined();
    expect(isAuthFailure(inboundOperationCause(thrown))).toBe(true);
  });

  it('preserves an ensureLabelIds authentication failure on the retry path', async () => {
    const test = makeDeps(
      jest.fn().mockRejectedValue(new Error('Initial label failure.')),
    );
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow();

    test.gmailApi.ensureLabelIds.mockRejectedValue(authError());
    setEmptyGmailHistory(test);
    let thrown: unknown;
    try {
      await useCase.sweepGmail();
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeDefined();
    expect(isAuthFailure(inboundOperationCause(thrown))).toBe(true);
  });

  it('does not classify a non-authentication label failure as an authentication failure', async () => {
    const test = makeDeps(
      jest.fn().mockRejectedValue(new Error('Precondition check failed.')),
    );
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    let thrown: unknown;
    try {
      await useCase.handleGmailDeliveries([delivery()]);
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeDefined();
    expect(isAuthFailure(inboundOperationCause(thrown))).toBe(false);
  });
});
