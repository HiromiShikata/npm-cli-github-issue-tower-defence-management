import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const config: InboundServeConfig = {
  stateFilePath: '/unused/state.json',
  sweepIntervalMinutes: 15,
  stallThresholdMinutes: 15,
  renewalMarginMinutes: 60,
  gmail: {
    mailboxAddress: 'mailbox@example.com',
    topicName: 'projects/example/topics/gmail',
    subscriptionName: 'projects/example/subscriptions/gmail',
    serviceAccountKeyFilePath: '/unused/key',
    userOAuthCredentialsFilePath: '/unused/oauth',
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
    serviceAccountKeyFilePath: '/unused/key',
    userOAuthCredentialsFilePath: '/unused/oauth',
  },
};

const task = {
  issueUrl: 'https://github.com/example/example-tasks/issues/1',
  title: 'Synthetic task',
};

const delivery = {
  ackId: 'synthetic-ack-940001',
  publishTimeIso: '2026-12-13T00:01:00Z',
  attributes: { 'ce-type': 'google.workspace.gmail.message.v1.created' },
  dataBase64: Buffer.from(
    JSON.stringify({ emailAddress: 'mailbox@example.com', historyId: 'h1' }),
  ).toString('base64'),
};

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

  load(): InboundServeState {
    return this.state;
  }

  update(change: (current: InboundServeState) => Partial<InboundServeState>) {
    this.state = { ...this.state, ...change(this.state) };
    return this.state;
  }
}

const gmailResource = (
  toAddress: string,
  id: string,
): GmailMessageResource => ({
  id,
  threadId: 'synthetic-notice-thread-940001',
  internalDate: String(Date.parse('2026-12-13T00:00:00Z')),
  labelIds: ['INBOX'],
  payload: {
    headers: [
      { name: 'From', value: 'mailer-daemon@example.com' },
      { name: 'To', value: toAddress },
      { name: 'Subject', value: 'Delivery Status Notification (Failure)' },
    ],
    mimeType: 'text/plain',
    body: {
      data: Buffer.from(
        'Message-ID: <synthetic-original@example.com>',
      ).toString('base64url'),
    },
  },
});

const runServe = async (toAddress: string, id: string) => {
  const commentOnTask = jest.fn<Promise<void>, [string, string]>(
    async () => undefined,
  );
  const createTask = jest.fn(async () => task);
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksMentioningAny: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(
      async (_repository: string, threadId: string) =>
        threadId === 'synthetic-original-thread-940001' ? [task] : [],
    ),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    taskRecordsConversation: jest.fn(async () => true),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask,
  };
  const processMessages = new ProcessInboundMessagesUseCase({
    taskRepository,
    processedStateRepository: {
      isProcessed: async () => false,
      markProcessed: jest.fn(async () => undefined),
    },
    triageRepository: {
      runTriage: jest.fn(async ({ prompt }: { prompt: string }) => ({
        rawText: JSON.stringify({
          judgements: [...prompt.matchAll(/messageId: (\S+)/g)].map(
            ([, messageId]) => ({
              messageId,
              category: 'action',
              candidateIssueUrl: task.issueUrl,
            }),
          ),
        }),
        inputTokens: 1,
        outputTokens: 1,
      })),
    },
    threadIdOfRfcMessageId: jest.fn(
      async () => 'synthetic-original-thread-940001',
    ),
  });
  const stateRepository = new FakeState();
  const gmailApi = {
    listHistoryMessageIds: jest.fn(async () => ({
      kind: 'ok' as const,
      historyId: 'h1',
      messageIds: [id],
      otherMessageIds: [],
    })),
    listMessageIdsSince: jest.fn(async () => []),
    findThreadIdByRfcMessageId: jest.fn(async () => null),
    currentHistoryId: jest.fn(async () => 'h1'),
    getMessage: jest.fn(async () => gmailResource(toAddress, id)),
    getAttachment: jest.fn(),
    ensureLabelIds: jest.fn(async () => ({ 'no-action': 'synthetic-label-1' })),
    addLabel: jest.fn(async () => undefined),
    renewWatch: jest.fn(async () => ({ expiresAtIso: '2026-12-14T00:00:00Z' })),
  };
  const useCase = new ServeInboundMessagesUseCase({
    processMessages,
    project,
    triageModel: 'triage-model',
    loadCriteriaText: () => 'criteria',
    config,
    pushSubscription: {
      pull: jest.fn(),
      acknowledge: jest.fn(async () => undefined),
    },
    gmailApi,
    chatSubscriptionApi: {
      ensureSubscription: jest.fn(async () => ({
        name: 'subscriptions/chat',
        expireTimeIso: '2026-12-14T00:00:00Z',
      })),
    },
    stateRepository,
    stallIssueRepository: {
      findOpenStallIssueUrl: jest.fn(async () => null),
      createStallIssue: jest.fn(async () => task.issueUrl),
    },
    logWriter: { write: jest.fn() },
    clock: { nowIso: jest.fn(() => '2026-12-13T00:02:00Z') },
    dryRun: false,
    recordIngestResult: jest.fn(async () => undefined),
    pendingIngestRecordRepository: {
      load: jest.fn(async () => []),
      save: jest.fn(async () => undefined),
    },
  });

  await useCase.handleGmailDeliveries([delivery]);
  return { commentOnTask, createTask };
};

describe('ServeInboundMessagesUseCase forwarding delivery failure', () => {
  it('creates no issue and adds no comment for a forwarding bounce', async () => {
    const result = await runServe(
      'forward+caf_=synthetic@example.com',
      'synthetic-message-940003',
    );

    expect(result.createTask).not.toHaveBeenCalled();
    expect(result.commentOnTask).not.toHaveBeenCalled();
  });

  it('keeps handling an external-recipient bounce on the recorded thread', async () => {
    const result = await runServe(
      'recipient@example.org',
      'synthetic-message-940004',
    );

    expect(result.commentOnTask).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(result.createTask).not.toHaveBeenCalled();
  });
});
