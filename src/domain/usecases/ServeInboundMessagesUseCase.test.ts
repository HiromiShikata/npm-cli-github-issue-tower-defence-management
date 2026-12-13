import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';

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

const delivery = (data: unknown): InboundPushDelivery => ({
  ackId: 'ack-1',
  publishTimeIso: '2026-12-13T00:00:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(JSON.stringify(data)).toString('base64'),
});

const gmailResource = (): GmailMessageResource => ({
  id: 'm1',
  threadId: 't1',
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

const message = (overrides: Partial<InboundMessage> = {}): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 't1',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-13T00:00:00.000Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

class FakeState {
  state = {
    serviceStartedAtIso: '2026-12-12T23:00:00Z',
    gmailHistoryId: 'h0',
    gmailLastSuccessAtIso: '2026-12-12T23:59:00Z',
    chatLastSuccessAtIso: '2026-12-12T23:59:00Z',
    gmailWatchExpiresAtIso: null,
    chatSubscriptionName: null,
    chatSubscriptionExpiresAtIso: null,
    lastSweepAtIso: null,
  };
  writes = 0;
  load() {
    return this.state;
  }
  save(next: typeof this.state) {
    this.state = next;
    this.writes += 1;
  }
}

const dependencies = (overrides: Record<string, unknown> = {}) => {
  const state = new FakeState();
  const acked: string[] = [];
  const labels: string[] = [];
  const logs: string[] = [];
  const processMessages = {
    execute: jest.fn().mockResolvedValue({
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
      triageUsages: [],
    }),
  };
  const deps = {
    processMessages,
    project: {
      projectCode: 'example',
      taskRepository: 'example/tasks',
      criteriaFilePath: '/tmp/criteria',
      skipLabelIds: [],
      newTaskLabelNames: [],
    },
    triageModel: 'model',
    criteriaText: 'criteria',
    config,
    pushSubscription: {
      pull: jest.fn(),
      acknowledge: jest.fn(async (_name: string, ids: string[]) => {
        acked.push(...ids);
      }),
    },
    gmailApi: {
      listHistoryMessageIds: jest
        .fn()
        .mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: ['m1'] }),
      listMessageIdsSince: jest.fn().mockResolvedValue([]),
      currentHistoryId: jest.fn().mockResolvedValue('h1'),
      getMessage: jest.fn().mockResolvedValue({}),
      ensureLabelIds: jest.fn().mockResolvedValue({ 'no-action': 'label-1' }),
      addLabel: jest.fn(async (id: string) => {
        labels.push(id);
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
    dryRun: false,
    ...overrides,
  };
  return { deps, state, acked, labels, logs, processMessages };
};

describe('ServeInboundMessagesUseCase', () => {
  it('acks only after terminal processing and advances the Gmail cursor', async () => {
    const { deps, acked, state, processMessages } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(processMessages.execute).toHaveBeenCalledWith(
      expect.objectContaining({ messages: [message()] }),
    );
    expect(acked).toEqual(['ack-1']);
    expect(state.state.gmailHistoryId).toBe('h1');
  });

  it('does not ack or advance cursor when processing is unjudged or failed', async () => {
    const { deps, acked, state } = dependencies({
      processMessages: {
        execute: jest.fn().mockResolvedValue({
          outcomes: [
            {
              messageKey: 'gmail:m1',
              outcome: 'failed',
              reason: 'triage failed',
            },
          ],
          triageUsages: [],
        }),
      },
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await expect(
      useCase.handleGmailDeliveries([
        delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
      ]),
    ).rejects.toThrow('triage failed');
    expect(acked).toEqual([]);
    expect(state.state.gmailHistoryId).toBe('h0');
  });

  it('uses listMessageIdsSince after history expiration', async () => {
    const { deps } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        listHistoryMessageIds: jest
          .fn()
          .mockResolvedValue({ kind: 'historyExpired' }),
        listMessageIdsSince: jest.fn().mockResolvedValue([]),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([]);
    expect(deps.gmailApi.listMessageIdsSince).toHaveBeenCalledWith(
      '2026-12-12T23:59:00Z',
    );
  });

  it('does not triage duplicate or SENT messages', async () => {
    const { deps, processMessages } = dependencies({
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest
          .fn()
          .mockResolvedValue({ ...gmailResource(), labelIds: ['SENT'] }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(processMessages.execute).not.toHaveBeenCalled();
  });

  it('performs zero writes in dry run while logging intended processing', async () => {
    const { deps, acked, state, logs } = dependencies({
      dryRun: true,
      gmailApi: {
        ...dependencies().deps.gmailApi,
        getMessage: jest.fn().mockResolvedValue(gmailResource()),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);
    expect(acked).toEqual([]);
    expect(state.writes).toBe(0);
    expect(logs.join('\n')).toContain('dryRun');
  });

  it('deduplicates an open stall issue and only creates when none is open', async () => {
    const { deps } = dependencies({
      clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T01:00:01Z') },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);
    await useCase.checkStalls();
    expect(deps.stallIssueRepository.createStallIssue).toHaveBeenCalledTimes(2);
    deps.stallIssueRepository.findOpenStallIssueUrl.mockResolvedValue(
      'https://github.com/example/tasks/issues/2',
    );
    await useCase.checkStalls();
    expect(deps.stallIssueRepository.createStallIssue).toHaveBeenCalledTimes(2);
  });
});
