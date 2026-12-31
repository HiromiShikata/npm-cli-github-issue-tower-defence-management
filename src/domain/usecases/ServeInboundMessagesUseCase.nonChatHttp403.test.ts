import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';

const config = {
  stateFilePath: '/placeholder/state.json',
  sweepIntervalMinutes: 15,
  stallThresholdMinutes: 15,
  renewalMarginMinutes: 60,
  gmail: {
    mailboxAddress: 'placeholder@example.com',
    topicName: 'projects/placeholder/topics/gmail',
    subscriptionName: 'projects/placeholder/subscriptions/gmail',
    serviceAccountKeyFilePath: '/placeholder/gmail-key',
    userOAuthCredentialsFilePath: '/placeholder/gmail-oauth',
    receivedLabelNames: {
      recorded: 'recorded',
      newTask: 'new-task',
      noAction: 'no-action',
    },
  },
  chat: {
    mailboxUserName: 'users/placeholder',
    subscriptionName: 'subscriptions/placeholder-chat',
    targetResource: '//chat.googleapis.com/spaces/-',
    eventType: 'google.workspace.chat.message.v1.created',
    notificationTopicName: 'projects/placeholder/topics/chat',
    subscriptionPullName: 'projects/placeholder/subscriptions/chat',
    serviceAccountKeyFilePath: '/placeholder/chat-key',
    userOAuthCredentialsFilePath: '/placeholder/chat-oauth',
  },
} satisfies InboundServeConfig;

const project = {
  projectCode: 'placeholder',
  taskRepository: 'placeholder/tasks',
  projectUrl: 'https://github.com/users/placeholder/projects/7',
  criteriaFilePath: '/placeholder/criteria',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const messageResource: GmailMessageResource = {
  id: 'placeholder-message',
  threadId: 'placeholder-thread',
  internalDate: String(Date.UTC(2026, 11, 20)),
  labelIds: [],
  payload: {
    headers: [
      { name: 'From', value: 'sender@example.com' },
      { name: 'Subject', value: 'placeholder subject' },
    ],
    mimeType: 'text/plain',
    body: { data: Buffer.from('placeholder body').toString('base64url') },
  },
};

const delivery: InboundPushDelivery = {
  ackId: 'placeholder-ack',
  publishTimeIso: '2026-12-20T00:00:00Z',
  attributes: {},
  dataBase64: Buffer.from(
    JSON.stringify({
      emailAddress: 'placeholder@example.com',
      historyId: 'placeholder-history',
    }),
  ).toString('base64'),
};

describe('ServeInboundMessagesUseCase non-chat HTTP failures', () => {
  it('retries a Gmail triage HTTP 403 failure without attaching an auth status', async () => {
    const processed = new Set<string>();
    const recordIngestResult = jest.fn(async () => undefined);
    const triageRepository: InboundTriageRepository = {
      runTriage: jest.fn(async () => {
        throw new Error('GitHub API HTTP 403');
      }),
    };
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(async () => undefined),
      createTask: jest.fn(async () => ({
        issueUrl: 'https://placeholder.invalid/task',
        title: 'placeholder',
      })),
    };
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: (
        input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
      ) =>
        new ProcessInboundMessagesUseCase({
          triageRepository,
          taskRepository,
          processedStateRepository: {
            isProcessed: async (key) => processed.has(key),
            markProcessed: async (keys) =>
              keys.forEach((key) => processed.add(key)),
          } satisfies InboundProcessedStateRepository,
          threadIdOfRfcMessageId: jest.fn(async () => null),
        }).execute(input),
    };
    const state: InboundServeState = {
      serviceStartedAtIso: '2026-12-19T00:00:00Z',
      gmailHistoryId: 'placeholder-history',
      gmailLastSuccessAtIso: '2026-12-20T00:00:00Z',
      gmailMessagesListedAtIso: '2026-12-20T00:00:00Z',
      chatLastSuccessAtIso: '2026-12-20T00:00:00Z',
      gmailWatchExpiresAtIso: null,
      chatSubscriptionName: null,
      chatSubscriptionExpiresAtIso: null,
      lastSweepAtIso: null,
      chatBaselineAtIso: null,
      recentNewTaskCreatedAtIso: [],
    };
    const useCase = new ServeInboundMessagesUseCase({
      processMessages,
      project,
      triageModel: 'placeholder-model',
      loadCriteriaText: () => 'placeholder criteria',
      config,
      pushSubscription: {
        pull: jest.fn(),
        acknowledge: jest.fn(async () => undefined),
      },
      gmailApi: {
        listHistoryMessageIds: jest.fn(async () => ({
          kind: 'ok' as const,
          historyId: 'placeholder-history',
          messageIds: ['placeholder-message'],
        })),
        listMessageIdsSince: jest.fn(async () => []),
        findThreadIdByRfcMessageId: jest.fn(async () => null),
        currentHistoryId: jest.fn(async () => 'placeholder-history'),
        getMessage: jest.fn(async () => messageResource),
        ensureLabelIds: jest.fn(async () => ({
          noAction: 'placeholder-label',
        })),
        addLabel: jest.fn(async () => undefined),
        renewWatch: jest.fn(async () => ({
          expiresAtIso: '2099-01-01T00:00:00Z',
        })),
      },
      chatSubscriptionApi: {
        ensureSubscription: jest.fn(async () => ({
          name: 'placeholder',
          expireTimeIso: '2099-01-01T00:00:00Z',
        })),
      },
      stateRepository: {
        load: () => state,
        update: (change) => Object.assign(state, change(state)),
      },
      stallIssueRepository: {
        findOpenStallIssueUrl: jest.fn(async () => null),
        createStallIssue: jest.fn(
          async () => 'https://placeholder.invalid/stall',
        ),
      },
      logWriter: { write: jest.fn() },
      clock: { nowIso: jest.fn(() => '2026-12-20T00:01:00Z') },
      dryRun: false,
      recordIngestResult,
      pendingIngestRecordRepository: {
        load: jest.fn(async () => []),
        save: jest.fn(async () => undefined),
      },
    });

    const failure = await useCase
      .handleGmailDeliveries([delivery])
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toHaveProperty('status');
    expect(processed.has('gmail:placeholder-message')).toBe(false);
    expect(recordIngestResult).toHaveBeenCalledWith(
      expect.objectContaining({
        outcomes: [
          {
            messageKey: 'gmail:placeholder-message',
            outcome: 'failed',
            reason: 'GitHub API HTTP 403',
          },
        ],
      }),
    );
  });
});
