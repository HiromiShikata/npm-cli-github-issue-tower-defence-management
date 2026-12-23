import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import { inboundTaskCommentBodyOf } from '../services/inboundMessage/inboundTaskComment';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';

const message = (senderAddress = 'sender@example.com'): InboundMessage => ({
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 't1',
  senderAddress,
  sentAtIso: '2026-12-13T00:00:00.000Z',
  subject: 'Your VERIFICATION CODE is ready',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
  threadHeaders: 'noReplyHeader',
});

const gmailResource = (
  labelIds: string[] = [],
  senderAddress = 'sender@example.com',
): GmailMessageResource => ({
  id: 'm1',
  threadId: 't1',
  internalDate: String(Date.parse('2026-12-13T00:00:00Z')),
  labelIds,
  payload: {
    headers: [
      { name: 'From', value: senderAddress },
      { name: 'Subject', value: 'Your VERIFICATION CODE is ready' },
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
  };

  load() {
    return this.state;
  }

  update(change: (current: InboundServeState) => Partial<InboundServeState>) {
    this.state = { ...this.state, ...change(this.state) };
    return this.state;
  }
}

const delivery = () => ({
  ackId: 'ack-1',
  publishTimeIso: '2026-12-13T00:00:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(
    JSON.stringify({ emailAddress: 'user@example.com', historyId: 'h1' }),
  ).toString('base64'),
});

const runRecheck = async (input: {
  domainPresent: boolean;
  status: string | null;
  searchOpenTasksMentioning?: jest.Mock;
  noticeMatches?: boolean;
  alreadyConsumed?: boolean;
  senderDomain?: string;
  initialNowIso?: string;
  sweepNowIso?: string;
}) => {
  const state = new FakeState();
  const processMessages = {
    execute: jest.fn().mockResolvedValue({
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
      triageUsages: [],
    }),
  };
  const recordIngestResult = jest.fn().mockResolvedValue(undefined);
  const acknowledge = jest.fn().mockResolvedValue(undefined);
  const commentOnTask = jest.fn().mockResolvedValue(undefined);
  const createTask = jest.fn();
  const searchOpenTasksMentioning =
    input.searchOpenTasksMentioning ??
    jest.fn().mockResolvedValue(
      input.domainPresent
        ? [
            {
              issueUrl: 'https://github.com/example/tasks/issues/7',
              title: 'task',
            },
          ]
        : [],
    );
  const readIssueStatus = jest
    .fn()
    .mockResolvedValue(
      input.domainPresent ? { status: input.status, isClosed: false } : null,
    );
  let nowIso = input.initialNowIso ?? '2026-12-13T00:01:00Z';
  const rawDeps = {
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
    config: {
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
        ...(input.noticeMatches === false
          ? {}
          : {
              consumedCodeNotice: {
                subjectIncludesAny: ['verification code'],
                labelName: 'consumed-code-label',
                waitMinutes: 5,
              },
            }),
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
    },
    pushSubscription: {
      pull: jest.fn(),
      acknowledge,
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
          gmailResource(
            input.alreadyConsumed ? ['consumed-label-id'] : [],
            `sender@${input.senderDomain ?? 'example.com'}`,
          ),
        ),
      ensureLabelIds: jest.fn().mockResolvedValue({
        'consumed-code-label': 'consumed-label-id',
        'no-action': 'no-action-id',
      }),
      addLabel: jest.fn().mockResolvedValue(undefined),
      renewWatch: jest
        .fn()
        .mockResolvedValue({ expiresAtIso: '2026-12-14T00:00:00Z' }),
    },
    chatSubscriptionApi: { ensureSubscription: jest.fn() },
    stateRepository: state,
    stallIssueRepository: {
      findOpenStallIssueUrl: jest.fn().mockResolvedValue(null),
      createStallIssue: jest
        .fn()
        .mockResolvedValue('https://github.com/example/tasks/issues/2'),
    },
    logWriter: { write: jest.fn() },
    clock: { nowIso: jest.fn(() => nowIso) },
    dryRun: false,
    recordIngestResult,
    pendingIngestRecordRepository: {
      load: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockResolvedValue(undefined),
    },
    taskRepository: {
      searchOpenTasksMentioning,
      commentOnTask,
      createTask,
    },
    issueStatusRepository: { readIssueStatus },
  };
  const useCase = new ServeInboundMessagesUseCase(rawDeps);
  await useCase.handleGmailDeliveries([delivery()]);
  processMessages.execute.mockClear();
  nowIso = input.sweepNowIso ?? '2026-12-13T00:05:00Z';
  let error: unknown;
  try {
    await useCase.sweepGmail();
  } catch (caught) {
    error = caught;
  }
  return {
    processMessages,
    recordIngestResult,
    commentOnTask,
    createTask,
    readIssueStatus,
    searchOpenTasksMentioning,
    state,
    error,
    acknowledge,
  };
};

describe('ServeInboundMessagesUseCase preparation-task matching', () => {
  it.each([
    {
      status: 'Preparation',
      domainPresent: true,
      preparationTaskCommented: true,
    },
    {
      status: 'In Progress',
      domainPresent: true,
      preparationTaskCommented: false,
    },
    { status: null, domainPresent: true, preparationTaskCommented: false },
    {
      status: 'Preparation',
      domainPresent: false,
      preparationTaskCommented: false,
    },
  ])(
    'routes only a matching Preparation task: $status / domain=$domainPresent',
    async ({ status, domainPresent, preparationTaskCommented }) => {
      const result = await runRecheck({ status, domainPresent });
      if (preparationTaskCommented) {
        expect(result.processMessages.execute).not.toHaveBeenCalled();
        expect(result.commentOnTask).toHaveBeenCalledWith(
          'https://github.com/example/tasks/issues/7',
          inboundTaskCommentBodyOf(message()),
        );
        expect(result.createTask).not.toHaveBeenCalled();
        expect(result.recordIngestResult).toHaveBeenCalledWith(
          expect.objectContaining({
            outcomes: [
              expect.objectContaining({
                messageKey: 'gmail:m1',
                outcome: 'preparationTaskCommented',
              }),
            ],
          }),
        );
        expect(result.state.state.consumedCodeHolds ?? []).toEqual([]);
        expect(result.state.state.gmailPendingRetries ?? []).toEqual([]);
        expect(result.acknowledge).toHaveBeenCalledWith(
          'projects/example/subscriptions/gmail',
          ['ack-1'],
        );
      } else {
        expect(result.processMessages.execute).toHaveBeenCalledTimes(1);
        expect(result.commentOnTask).not.toHaveBeenCalled();
      }
    },
  );

  it('records a preparation-task lookup error as a failed message outcome', async () => {
    const searchError = new Error('preparation task lookup failed');
    const searchOpenTasksMentioning = jest.fn().mockRejectedValue(searchError);
    const result = await runRecheck({
      status: 'Preparation',
      domainPresent: true,
      searchOpenTasksMentioning,
    });

    expect(result.error).toEqual(
      expect.objectContaining({
        message:
          'triage failed for message gmail:m1: preparation task lookup failed',
      }),
    );
    expect(result.recordIngestResult).toHaveBeenCalledWith(
      expect.objectContaining({
        outcomes: [
          expect.objectContaining({
            messageKey: 'gmail:m1',
            outcome: 'failed',
          }),
        ],
      }),
    );
  });

  it('does not check preparation tasks for an unmatched notice or consumed message', async () => {
    const unmatched = await runRecheck({
      status: 'Preparation',
      domainPresent: false,
      noticeMatches: false,
    });
    expect(unmatched.processMessages.execute).toHaveBeenCalledTimes(1);
    expect(unmatched.searchOpenTasksMentioning).not.toHaveBeenCalled();

    const consumed = await runRecheck({
      status: 'Preparation',
      domainPresent: true,
      alreadyConsumed: true,
    });
    expect(consumed.processMessages.execute).not.toHaveBeenCalled();
    expect(consumed.searchOpenTasksMentioning).not.toHaveBeenCalled();
  });

  it.each([
    { domainPresent: true, preparationTaskCommented: true },
    { domainPresent: false, preparationTaskCommented: false },
  ])(
    'checks Preparation tasks when a consumed-code message arrives after its hold is due: task=$domainPresent',
    async ({ domainPresent, preparationTaskCommented }) => {
      const result = await runRecheck({
        domainPresent,
        status: 'Preparation',
        initialNowIso: '2026-12-13T00:06:00Z',
        sweepNowIso: '2026-12-13T00:07:00Z',
      });

      expect(result.state.state.consumedCodeHolds ?? []).toEqual([]);
      if (preparationTaskCommented) {
        expect(result.searchOpenTasksMentioning).toHaveBeenCalledWith(
          'example/tasks',
          'example.com',
          { includeComments: true },
        );
        expect(result.processMessages.execute).not.toHaveBeenCalled();
        expect(result.commentOnTask).toHaveBeenCalledWith(
          'https://github.com/example/tasks/issues/7',
          inboundTaskCommentBodyOf(message()),
        );
        expect(result.createTask).not.toHaveBeenCalled();
        expect(result.recordIngestResult).toHaveBeenCalledWith(
          expect.objectContaining({
            outcomes: [
              expect.objectContaining({
                messageKey: 'gmail:m1',
                outcome: 'preparationTaskCommented',
              }),
            ],
          }),
        );
      } else {
        expect(result.processMessages.execute).toHaveBeenCalledTimes(1);
        expect(result.commentOnTask).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    'gmail.com',
    'yahoo.co.jp',
    'outlook.com',
    'hotmail.com',
    'icloud.com',
  ])(
    'routes free-mail sender %s through normal triage without a Preparation-task search',
    async (senderDomain) => {
      const result = await runRecheck({
        domainPresent: true,
        status: 'Preparation',
        senderDomain,
      });

      expect(result.searchOpenTasksMentioning).not.toHaveBeenCalled();
      expect(result.processMessages.execute).toHaveBeenCalledTimes(1);
      expect(result.commentOnTask).not.toHaveBeenCalled();
    },
  );

  it.each([0, 1, 2, 3])(
    'requires exactly one Preparation task candidate: count=%s',
    async (candidateCount) => {
      const candidates = Array.from({ length: candidateCount }, (_, index) => ({
        issueUrl: `https://github.com/example/tasks/issues/${index + 7}`,
        title: 'task',
      }));
      const searchOpenTasksMentioning = jest.fn().mockResolvedValue(candidates);
      const result = await runRecheck({
        domainPresent: candidateCount > 0,
        status: 'Preparation',
        searchOpenTasksMentioning,
      });

      if (candidateCount === 1) {
        expect(result.processMessages.execute).not.toHaveBeenCalled();
        expect(result.commentOnTask).toHaveBeenCalledWith(
          candidates[0].issueUrl,
          inboundTaskCommentBodyOf(message()),
        );
        expect(result.recordIngestResult).toHaveBeenCalledWith(
          expect.objectContaining({
            outcomes: [
              expect.objectContaining({
                messageKey: 'gmail:m1',
                outcome: 'preparationTaskCommented',
              }),
            ],
          }),
        );
      } else {
        expect(result.processMessages.execute).toHaveBeenCalledTimes(1);
        expect(result.commentOnTask).not.toHaveBeenCalled();
      }
    },
  );
});
