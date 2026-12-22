import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';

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
    receivedLabelNames: { recorded: 'recorded', newTask: 'new-task', noAction: 'no-action' },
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

const gmailResource = (id: string, labelIds: string[] = []): GmailMessageResource => ({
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
  dataBase64: Buffer.from(JSON.stringify({ emailAddress: 'user@example.com', historyId: 'h1' })).toString('base64'),
});

const setup = (overrides: Record<string, unknown> = {}) => {
  const state = baseState();
  const logs: string[] = [];
  const processMessages = {
    execute: jest.fn().mockResolvedValue({ outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }], triageUsages: [] }),
  };
  const gmailApi = {
    listHistoryMessageIds: jest.fn().mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: ['m1'], otherMessageIds: [] }),
    listMessageIdsSince: jest.fn().mockResolvedValue([]),
    currentHistoryId: jest.fn().mockResolvedValue('h1'),
    getMessage: jest.fn().mockImplementation(async (id: string) => gmailResource(id)),
    ensureLabelIds: jest.fn().mockResolvedValue({}),
    addLabel: jest.fn().mockResolvedValue(undefined),
    renewWatch: jest.fn().mockResolvedValue({ expiresAtIso: '2026-12-14T00:00:00Z' }),
  };
  const deps = {
    processMessages,
    project: { projectCode: 'example', taskRepository: 'example/tasks', criteriaFilePath: '/tmp/criteria', skipLabelIds: [], newTaskLabelNames: [], newTaskLabelRules: [] },
    triageModel: 'model',
    loadCriteriaText: () => 'criteria',
    config,
    pushSubscription: { pull: jest.fn(), acknowledge: jest.fn().mockResolvedValue(undefined) },
    gmailApi,
    chatSubscriptionApi: { ensureSubscription: jest.fn().mockResolvedValue({ name: 'chat', expireTimeIso: '2026-12-14T00:00:00Z' }) },
    stateRepository: { load: () => state, update: (change: (current: TestState) => Partial<TestState>) => Object.assign(state, change(state)) },
    stallIssueRepository: { findOpenStallIssueUrl: jest.fn().mockResolvedValue(null), createStallIssue: jest.fn().mockResolvedValue('https://example.invalid/stall') },
    logWriter: { write: jest.fn((line: string) => logs.push(line)) },
    clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T00:01:00Z') },
    recordIngestResult: jest.fn().mockResolvedValue(undefined),
    pendingIngestRecordRepository: { load: jest.fn().mockResolvedValue([]), save: jest.fn().mockResolvedValue(undefined) },
    dryRun: false,
    ...overrides,
  };
  return { deps, state, logs, processMessages, gmailApi };
};

describe('ServeInboundMessagesUseCase pending Gmail retries', () => {
  it.each([
    ['failed', 'triage failed'],
    ['unjudged', 'no judgement'],
  ] as const)('advances the cursor and records a %s message for retry', async (outcome, reason) => {
    const test = setup({ processMessages: { execute: jest.fn().mockResolvedValue({ outcomes: [{ messageKey: 'gmail:m1', outcome, reason }], triageUsages: [] }) } });
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.handleGmailDeliveries([delivery()])).rejects.toThrow('triage failed for message gmail:m1');
    expect(test.state.gmailHistoryId).toBe('h1');
    expect(test.state.gmailLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
    expect(test.state.gmailPendingRetries).toEqual([{ messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' }]);
    expect(test.logs.join('\n')).toContain(`"outcome":"${outcome}"`);
  });

  it('retries pending failures until success and preserves the first failure time', async () => {
    const processMessages = { execute: jest.fn()
      .mockResolvedValueOnce({ outcomes: [{ messageKey: 'gmail:m1', outcome: 'failed', reason: 'boom' }], triageUsages: [] })
      .mockResolvedValueOnce({ outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }], triageUsages: [] }) };
    const test = setup({ processMessages, gmailApi: { ...setup().gmailApi, listHistoryMessageIds: jest.fn().mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }) } });
    test.state.gmailPendingRetries = [{ messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' }];
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.sweepGmail()).rejects.toThrow('triage failed for message gmail:m1');
    expect(test.state.gmailPendingRetries).toEqual([{ messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' }]);
    await useCase.sweepGmail();
    expect(test.gmailApi.getMessage).toHaveBeenCalledWith('m1');
    expect(test.processMessages.execute).toHaveBeenCalledTimes(2);
    expect(test.state.gmailPendingRetries).toEqual([]);
  });

  it('removes a pending message when its retry is skipped', async () => {
    const test = setup({ gmailApi: { ...setup().gmailApi, listHistoryMessageIds: jest.fn().mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }), getMessage: jest.fn().mockResolvedValue(gmailResource('m1', ['skip'])) }, project: { ...setup().deps.project, skipLabelIds: ['skip'] } });
    test.state.gmailPendingRetries = [{ messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' }];
    await new ServeInboundMessagesUseCase(test.deps).sweepGmail();
    expect(test.state.gmailPendingRetries).toEqual([]);
    expect(test.processMessages.execute).not.toHaveBeenCalled();
  });

  it('processes new mail while retrying pending mail and excludes the retry from history results', async () => {
    const test = setup({ gmailApi: { ...setup().gmailApi, listHistoryMessageIds: jest.fn().mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: ['m1', 'm2'] }) } });
    test.state.gmailPendingRetries = [{ messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' }];
    await new ServeInboundMessagesUseCase(test.deps).handleGmailDeliveries([delivery()]);
    expect(test.gmailApi.listHistoryMessageIds).toHaveBeenCalledWith('h0');
    expect(test.gmailApi.getMessage).toHaveBeenCalledTimes(2);
    expect(test.processMessages.execute).toHaveBeenCalledTimes(1);
    expect(test.processMessages.execute.mock.calls[0][0].messages.map((item: { messageId: string }) => item.messageId)).toEqual(['m1', 'm2']);
  });

  it('keeps failed attempts visible and opens a Gmail stall for an old pending failure', async () => {
    const test = setup({ processMessages: { execute: jest.fn().mockResolvedValue({ outcomes: [{ messageKey: 'gmail:m1', outcome: 'failed', reason: 'boom' }], triageUsages: [] }) } });
    test.state.gmailPendingRetries = [{ messageId: 'm1', firstFailedAtIso: '2026-12-12T23:00:00Z' }];
    const useCase = new ServeInboundMessagesUseCase(test.deps);
    await expect(useCase.sweepGmail()).rejects.toThrow('triage failed for message gmail:m1');
    expect(test.logs.join('\n')).toContain('"outcome":"failed"');
    await useCase.checkStalls();
    expect(test.deps.stallIssueRepository.createStallIssue).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('gmail') }));
  });

  it('does not open a Gmail stall for a recent pending failure', async () => {
    const test = setup();
    test.state.gmailPendingRetries = [{ messageId: 'm1', firstFailedAtIso: '2026-12-13T00:00:30Z' }];
    await new ServeInboundMessagesUseCase(test.deps).checkStalls();
    expect(test.deps.stallIssueRepository.createStallIssue).not.toHaveBeenCalled();
  });

  it('removes a pending message that is no longer in the mailbox', async () => {
    const test = setup({ gmailApi: { ...setup().gmailApi, listHistoryMessageIds: jest.fn().mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }), getMessage: jest.fn().mockResolvedValue(null) } });
    test.state.gmailPendingRetries = [{ messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' }];
    await new ServeInboundMessagesUseCase(test.deps).sweepGmail();
    expect(test.state.gmailPendingRetries).toEqual([]);
    expect(test.logs.join('\n')).toContain('skipped Gmail message m1: no longer in the mailbox');
  });

  it('does not change state in dry run', async () => {
    const test = setup({ dryRun: true });
    test.state.gmailPendingRetries = [{ messageId: 'm1', firstFailedAtIso: '2026-12-13T00:01:00Z' }];
    const before = structuredClone(test.state);
    await new ServeInboundMessagesUseCase(test.deps).handleGmailDeliveries([delivery()]);
    expect(test.state).toEqual(before);
  });

  it.each(['rateLimited', 'searchRateLimited'] as const)('does not advance the cursor or add a %s message to pending retries', async (outcome) => {
    const test = setup({ processMessages: { execute: jest.fn().mockResolvedValue({ outcomes: [{ messageKey: 'gmail:m1', outcome, reason: 'limited' }], triageUsages: [] }) } });
    await new ServeInboundMessagesUseCase(test.deps).handleGmailDeliveries([delivery()]);
    expect(test.state.gmailHistoryId).toBe('h0');
    expect(test.state.gmailPendingRetries ?? []).toEqual([]);
  });
});
