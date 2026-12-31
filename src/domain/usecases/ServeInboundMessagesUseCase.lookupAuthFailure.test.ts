import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import { withDistinctiveNameExtraction } from './inboundTriageTestHelper';

const config: InboundServeConfig = {
  stateFilePath: '/placeholder/state.json',
  sweepIntervalMinutes: 15,
  stallThresholdMinutes: 15,
  renewalMarginMinutes: 60,
  gmail: {
    mailboxAddress: 'mailbox@example.com',
    topicName: 'gmail-topic',
    subscriptionName: 'gmail-subscription',
    serviceAccountKeyFilePath: '/placeholder/gmail-key',
    userOAuthCredentialsFilePath: '/placeholder/gmail-oauth',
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
    serviceAccountKeyFilePath: '/placeholder/chat-key',
    userOAuthCredentialsFilePath: '/placeholder/chat-oauth',
  },
};

const project: InboundIngestProjectConfig = {
  projectCode: 'placeholder',
  taskRepository: 'placeholder/tasks',
  projectUrl: 'https://github.com/users/placeholder/projects/7',
  criteriaFilePath: '/placeholder/criteria',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const delivery: InboundPushDelivery = {
  ackId: 'ack-1',
  publishTimeIso: '2026-12-20T00:00:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(
    JSON.stringify({
      message: {
        name: 'spaces/example/messages/answer',
        thread: { name: 'spaces/example/threads/thread' },
        sender: { name: 'users/owner' },
        createTime: '2026-12-20T00:00:00Z',
        text: 'answer',
        space: { name: 'spaces/example', spaceType: 'SPACE' },
      },
    }),
  ).toString('base64'),
};

describe('ServeInboundMessagesUseCase permanent chat lookup failures', () => {
  it.each([401, 403])(
    'records a thread-key answer, processes the message, runs triage, and does not stop the serve run after a permanent chat space lookup HTTP %s failure',
    async (status) => {
      const lookupError = Object.assign(new Error(`HTTP ${status}`), {
        retryable: false,
        status,
        spaceName: 'spaces/example',
      });
      const processed = new Set<string>();
      const recordAnswer = jest.fn(async () => undefined);
      const recordIngestResult = jest.fn(async () => undefined);
      const triage = jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'spaces/example/messages/answer',
              category: 'ignore',
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      }));
      const processMessages = {
        isProcessed: jest.fn().mockResolvedValue(false),
        execute: (
          input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
        ) =>
          new ProcessInboundMessagesUseCase({
            skippedMessageLog: { append: jest.fn(async () => undefined) },
            triageRepository: {
              runTriage: withDistinctiveNameExtraction(triage),
            },
            taskRepository: {
              searchOpenTasksMentioning: async () => [],
              searchOpenTasksRecordingConversation: async () => [],
              findTaskByExactTitleUpdatedSince: async () => null,
              commentOnTask: async () => undefined,
              createTask: async () => ({
                issueUrl: 'https://example.invalid/1',
                title: 'placeholder',
              }),
            },
            processedStateRepository: {
              isProcessed: async (key) => processed.has(key),
              markProcessed: async (keys) =>
                keys.forEach((key) => processed.add(key)),
            },
            threadIdOfRfcMessageId: jest.fn(async () => null),
            threadAnswerRepository: {
              readAnswers: async () => [],
              recordAnswer,
            },
            chatSpaceRepository: {
              isDirectMessageSpace: async () => {
                throw lookupError;
              },
            },
          }).execute({ ...input, ownerSenderIds: ['users/owner'] }),
      };
      const state = {
        serviceStartedAtIso: '2026-12-19T00:00:00Z',
        gmailHistoryId: 'history',
        gmailLastSuccessAtIso: '2026-12-20T00:00:00Z',
        gmailMessagesListedAtIso: '2026-12-20T00:00:00Z',
        chatLastSuccessAtIso: '2026-12-20T00:00:00Z',
        gmailWatchExpiresAtIso: null,
        chatSubscriptionName: 'chat-subscription',
        chatSubscriptionExpiresAtIso: null,
        lastSweepAtIso: null,
        chatBaselineAtIso: '2026-12-19T00:00:00Z',
        recentNewTaskCreatedAtIso: [],
      };
      const useCase = new ServeInboundMessagesUseCase({
        processMessages,
        project,
        triageModel: 'model',
        loadCriteriaText: () => 'criteria',
        config,
        pushSubscription: {
          pull: async () => [],
          acknowledge: async () => undefined,
        },
        gmailApi: {
          listHistoryMessageIds: async () => ({
            kind: 'ok',
            historyId: 'history',
            messageIds: [],
          }),
          listMessageIdsSince: async () => [],
          findThreadIdByRfcMessageId: jest.fn(async () => null),
          currentHistoryId: async () => 'history',
          getMessage: async () => null,
          ensureLabelIds: async () => ({}),
          addLabel: async () => undefined,
          renewWatch: async () => ({ expiresAtIso: '2099-01-01T00:00:00Z' }),
        },
        chatSubscriptionApi: {
          ensureSubscription: async () => ({
            name: 'chat-subscription',
            expireTimeIso: '2099-01-01T00:00:00Z',
          }),
        },
        stateRepository: {
          load: () => state,
          update: (change) => Object.assign(state, change(state)),
        },
        stallIssueRepository: {
          findOpenStallIssueUrl: async () => null,
          createStallIssue: async () => 'https://example.invalid/stall',
        },
        logWriter: { write: jest.fn() },
        clock: { nowIso: () => '2026-12-20T00:00:00Z' },
        dryRun: false,
        recordIngestResult,
        pendingIngestRecordRepository: {
          load: async () => [],
          save: async () => undefined,
        },
        ownerSenderIds: ['users/owner'],
      });

      await expect(
        useCase.handleChatDeliveries([delivery]),
      ).resolves.toBeUndefined();
      expect(recordAnswer).toHaveBeenCalledWith({
        threadKey: 'spaces/example/threads/thread',
        answeredAtIso: '2026-12-20T00:00:00Z',
      });
      expect(triage).toHaveBeenCalledTimes(1);
      expect(processed.has('chat:spaces/example/messages/answer')).toBe(true);
      expect(recordIngestResult).toHaveBeenCalledWith(
        expect.objectContaining({
          outcomes: [
            {
              messageKey: 'chat:spaces/example/messages/answer',
              outcome: 'ignored',
            },
          ],
        }),
      );
    },
  );
});
