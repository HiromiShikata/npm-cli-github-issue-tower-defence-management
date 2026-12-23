import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';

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

// The first addLabel call for m1 fails with the Gmail error seen in production.
const failFirstLabelOfM1 = () => {
  let failed = false;
  return jest.fn(async (id: string) => {
    if (id === 'm1' && !failed) {
      failed = true;
      throw new Error('Precondition check failed.');
    }
  });
};

const makeDeps = (addLabel: jest.Mock) => {
  const state = baseState();
  const logs: string[] = [];
  const processMessages = {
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
});
