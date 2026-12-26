import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import { GoogleChatSpaceApi } from '../../repositories/GoogleChatSpaceApi';
import {
  serveInboundMessageIngest,
  type ServeInboundMessageAdapterFactory,
} from './serveInboundMessageIngest';
import { withDistinctiveNameExtraction } from '../../../domain/usecases/inboundTriageTestHelper';

const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), 'placeholder-inbound-'),
);
const originalTokenPath = process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
beforeEach(() => {
  process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH =
    '/placeholder/token-list.json';
});
afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));
afterAll(() => {
  if (originalTokenPath === undefined)
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
  else process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = originalTokenPath;
});

const writeConfig = (): string => {
  const criteriaFilePath = path.join(directory, 'placeholder-criteria.md');
  fs.writeFileSync(criteriaFilePath, 'placeholder criteria');
  const configFilePath = path.join(directory, 'placeholder-config.yaml');
  fs.writeFileSync(
    configFilePath,
    YAML.stringify({
      inboundMessageIngest: {
        stateFilePath: path.join(directory, 'placeholder-processed.json'),
        triage: { model: 'placeholder-model' },
        projects: [
          {
            projectCode: 'placeholder',
            taskRepository: 'placeholder/tasks',
            projectUrl: 'https://github.com/users/placeholder/projects/7',
            criteriaFilePath,
            skipLabelIds: [],
            newTaskLabelNames: [],
          },
        ],
        serve: {
          stateFilePath: path.join(directory, 'placeholder-serve.json'),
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
            mailboxUserName: 'users/placeholder-mailbox',
            subscriptionName: 'subscriptions/placeholder-chat',
            targetResource: '//chat.googleapis.com/spaces/-',
            eventType: 'google.workspace.chat.message.v1.created',
            notificationTopicName: 'projects/placeholder/topics/chat',
            subscriptionPullName: 'projects/placeholder/subscriptions/chat',
            serviceAccountKeyFilePath: '/placeholder/chat-key',
            userOAuthCredentialsFilePath: '/placeholder/chat-oauth',
          },
        },
      },
    }),
  );
  return configFilePath;
};

const chatDelivery = {
  ackId: 'placeholder-chat-ack',
  publishTimeIso: '2026-12-20T00:00:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(
    JSON.stringify({
      message: {
        name: 'spaces/placeholder/messages/answer',
        thread: { name: 'spaces/placeholder/threads/thread' },
        sender: { name: 'users/placeholder-owner' },
        createTime: '2026-12-20T00:00:00Z',
        text: 'placeholder answer',
        space: { name: 'spaces/placeholder', spaceType: 'SPACE' },
      },
    }),
  ).toString('base64'),
};

describe('serveInboundMessageIngest chat lookup failures', () => {
  it.each([401, 403])(
    'records a thread-key answer, processes the message, runs triage, and does not stop the serve run after a chat space lookup HTTP %s failure',
    async (status) => {
      const processed = new Set<string>();
      const state = {
        serviceStartedAtIso: '2026-12-19T00:00:00Z',
        gmailHistoryId: 'placeholder-history',
        gmailLastSuccessAtIso: '2026-12-20T00:00:00Z',
        gmailMessagesListedAtIso: '2026-12-20T00:00:00Z',
        chatLastSuccessAtIso: '2026-12-20T00:00:00Z',
        gmailWatchExpiresAtIso: null,
        chatSubscriptionName: 'subscriptions/placeholder-chat',
        chatSubscriptionExpiresAtIso: null,
        lastSweepAtIso: null,
        chatBaselineAtIso: '2026-12-19T00:00:00Z',
        recentNewTaskCreatedAtIso: [],
      };
      const chatClient = {
        spaces: {
          get: jest.fn().mockRejectedValue({
            response: { status },
            message: `placeholder HTTP ${status}`,
          }),
        },
      };
      const chatSpaceRepository = new GoogleChatSpaceApi(chatClient, {});
      const triage = jest.fn(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'spaces/placeholder/messages/answer',
              category: 'ignore',
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      }));
      const recordAnswer = jest.fn(async () => undefined);
      const terminationError = Object.assign(
        new Error('placeholder termination sentinel'),
        { code: 401, response: { status: 401 } },
      );
      const logWriter = { write: jest.fn() };
      const acknowledge = jest.fn(async () => undefined);
      let chatPulls = 0;
      let chatPullCompleted = false;
      const factory: ServeInboundMessageAdapterFactory = async () => ({
        pushSubscription: {
          pull: async (name) => {
            if (name.endsWith('/chat')) {
              chatPulls += 1;
              if (chatPulls === 1) return [chatDelivery];
              chatPullCompleted = true;
              return [];
            }
            if (chatPullCompleted) throw terminationError;
            return [];
          },
          acknowledge,
        },
        gmailApi: {
          listHistoryMessageIds: jest.fn(async () => ({
            kind: 'ok' as const,
            historyId: 'placeholder-history',
            messageIds: [],
          })),
          listMessageIdsSince: jest.fn(async () => []),
          findThreadIdByRfcMessageId: jest.fn(async () => null),
          currentHistoryId: jest.fn(async () => 'placeholder-history'),
          getMessage: jest.fn(async () => null),
          ensureLabelIds: jest.fn(async () => ({})),
          addLabel: jest.fn(async () => undefined),
          renewWatch: jest.fn(async () => ({
            expiresAtIso: '2099-01-01T00:00:00Z',
          })),
        },
        chatSubscriptionApi: {
          ensureSubscription: jest.fn(async () => ({
            name: 'subscriptions/placeholder-chat',
            expireTimeIso: '2099-01-01T00:00:00Z',
          })),
        },
        chatSpaceRepository,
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
        taskRepository: {
          searchOpenTasksMentioning: jest.fn(async () => []),
          searchOpenTasksRecordingConversation: jest.fn(async () => []),
          findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
          commentOnTask: jest.fn(async () => undefined),
          createTask: jest.fn(async () => ({
            issueUrl: 'https://placeholder.invalid/task',
            title: 'placeholder',
          })),
        },
        processedStateRepository: {
          isProcessed: async (key) => processed.has(key),
          markProcessed: async (keys) =>
            keys.forEach((key) => processed.add(key)),
        },
        triageRepository: {
          runTriage: withDistinctiveNameExtraction(triage),
        },
        threadAnswerRepository: {
          readAnswers: jest.fn(async () => []),
          recordAnswer,
        },
        clock: { nowIso: () => '2026-12-20T00:01:00Z' },
        logWriter,
        recordIngestResult: jest.fn(async () => undefined),
        pendingIngestRecordRepository: {
          load: jest.fn(async () => []),
          save: jest.fn(async () => undefined),
        },
        ownerSenderIds: ['users/placeholder-owner'],
        sleep: jest.fn(async () => undefined),
      });

      await expect(
        serveInboundMessageIngest(
          {
            configFilePath: writeConfig(),
            projectCode: 'placeholder',
            dryRun: false,
          },
          { runCommand: jest.fn(), spawnInteractive: jest.fn() },
          factory,
        ),
      ).rejects.toThrow('placeholder termination sentinel');

      expect(chatClient.spaces.get).toHaveBeenCalledTimes(1);
      expect(triage).toHaveBeenCalledTimes(1);
      expect(recordAnswer).toHaveBeenCalledWith({
        threadKey: 'spaces/placeholder/threads/thread',
        answeredAtIso: '2026-12-20T00:00:00Z',
      });
      expect(processed.has('chat:spaces/placeholder/messages/answer')).toBe(
        true,
      );
      expect(acknowledge).toHaveBeenCalledWith(
        'projects/placeholder/subscriptions/chat',
        ['placeholder-chat-ack'],
      );
      expect(logWriter.write).toHaveBeenCalledWith(
        expect.stringContaining(String(status)),
      );
    },
  );
});
