import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import type { InboundMessageOutcome } from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import {
  serveInboundMessageIngest,
  type ServeInboundMessageAdapterFactory,
} from './serveInboundMessageIngest';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-placeholder-'));
const runner = { runCommand: jest.fn(), spawnInteractive: jest.fn() };

const configFile = (): string => {
  const criteriaFile = path.join(directory, 'criteria.md');
  fs.writeFileSync(criteriaFile, 'placeholder criteria');
  const configPath = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    configPath,
    YAML.stringify({
      inboundMessageIngest: {
        stateFilePath: path.join(directory, 'processed.json'),
        triage: { model: 'placeholder-model' },
        projects: [
          {
            projectCode: 'placeholder',
            taskRepository: 'placeholder/tasks',
            projectUrl: 'https://github.com/users/placeholder/projects/7',
            criteriaFilePath: criteriaFile,
            skipLabelIds: [],
            newTaskLabelNames: [],
          },
        ],
        serve: {
          stateFilePath: path.join(directory, 'serve.json'),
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
              recorded: 'placeholder-recorded',
              newTask: 'placeholder-new-task',
              noAction: 'placeholder-no-action',
            },
          },
          chat: {
            mailboxUserName: 'users/placeholder-mailbox',
            subscriptionName: 'placeholder/chat-subscription',
            targetResource: '//chat.googleapis.com/spaces/-',
            eventType: 'google.workspace.chat.message.v1.created',
            notificationTopicName: 'projects/placeholder/topics/chat',
            subscriptionPullName: 'placeholder/chat-pull',
            serviceAccountKeyFilePath: '/placeholder/chat-key',
            userOAuthCredentialsFilePath: '/placeholder/chat-oauth',
          },
        },
      },
    }),
  );
  return configPath;
};

type PendingRecord = {
  outcomes: InboundMessageOutcome[];
  messages: unknown[];
  nowIso: string;
};

const delivery = {
  ackId: 'placeholder-ack',
  publishTimeIso: '2026-12-18T10:00:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(
    JSON.stringify({
      message: {
        name: 'spaces/placeholder/messages/placeholder',
        sender: {
          name: 'users/placeholder-owner',
          displayName: 'Placeholder Owner',
        },
        createTime: '2026-12-18T10:00:00Z',
        text: 'placeholder answer',
        thread: { name: 'spaces/placeholder/threads/placeholder' },
        space: { name: 'spaces/placeholder', spaceType: 'SPACE' },
      },
    }),
  ).toString('base64'),
};

const createFactory = (logs: string[], records: PendingRecord[]) => {
  let chatPulls = 0;
  const processed = new Set<string>();
  const state = {
    serviceStartedAtIso: '2026-12-18T10:00:00Z',
    gmailHistoryId: 'placeholder-history',
    gmailLastSuccessAtIso: null,
    gmailMessagesListedAtIso: null,
    chatLastSuccessAtIso: null,
    gmailWatchExpiresAtIso: '2099-01-01T00:00:00Z',
    chatSubscriptionName: 'placeholder/chat-subscription',
    chatSubscriptionExpiresAtIso: '2099-01-01T00:00:00Z',
    lastSweepAtIso: null,
    chatBaselineAtIso: null,
    recentNewTaskCreatedAtIso: [],
  };
  const factory: ServeInboundMessageAdapterFactory = async () => ({
    pushSubscription: {
      pull: async (name) => {
        if (name === 'placeholder/chat-pull') {
          chatPulls += 1;
          if (chatPulls === 1) return [delivery];
          throw Object.assign(new Error('placeholder authentication failure'), {
            code: 401,
          });
        }
        throw Object.assign(new Error('placeholder authentication failure'), {
          code: 401,
        });
      },
      acknowledge: async () => undefined,
    },
    gmailApi: {
      listHistoryMessageIds: async () => ({
        kind: 'ok',
        historyId: 'placeholder-history',
        messageIds: [],
      }),
      listMessageIdsSince: async () => [],
      findThreadIdByRfcMessageId: jest.fn(async () => null),
      currentHistoryId: async () => 'placeholder-history',
      getMessage: async () => null,
      ensureLabelIds: async () => ({}),
      addLabel: async () => undefined,
      renewWatch: async () => ({ expiresAtIso: '2099-01-01T00:00:00Z' }),
    },
    chatSubscriptionApi: {
      ensureSubscription: async () => ({
        name: 'placeholder/chat-subscription',
        expireTimeIso: '2099-01-01T00:00:00Z',
      }),
    },
    stateRepository: {
      load: () => state,
      update: (change) => Object.assign(state, change(state)),
    },
    stallIssueRepository: {
      findOpenStallIssueUrl: async () => null,
      createStallIssue: async () => 'https://placeholder.invalid/tasks/1',
    },
    taskRepository: {
      searchOpenTasksMentioning: async () => [],
      searchOpenTasksRecordingConversation: async () => [],
      findTaskByExactTitleUpdatedSince: async () => null,
      commentOnTask: async () => undefined,
      createTask: async () => ({
        issueUrl: 'https://placeholder.invalid/tasks/1',
        title: 'placeholder',
      }),
    },
    processedStateRepository: {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    },
    triageRepository: {
      runTriage: async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'spaces/placeholder/messages/placeholder',
              category: 'ignore',
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      }),
    },
    clock: { nowIso: () => '2026-12-18T10:00:00Z' },
    logWriter: { write: (line) => logs.push(line) },
    recordIngestResult: async (record) => {
      records.push(record);
    },
    pendingIngestRecordRepository: {
      load: async () => [],
      save: async () => undefined,
    },
    sleep: async () => undefined,
    threadAnswerRepository: {
      readAnswers: async () => [],
      recordAnswer: async () => undefined,
    },
    chatSpaceRepository: {
      isDirectMessageSpace: async () => {
        const error = Object.assign(new Error('placeholder lookup failure'), {
          retryable: false,
          status: 404,
          spaceName: 'spaces/placeholder',
        });
        throw error;
      },
    },
    ownerSenderIds: ['users/placeholder-owner'],
  });
  return factory;
};

afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

describe('serveInboundMessageIngest lookup error log wiring', () => {
  it('writes the permanent chat lookup space and status through the injected log writer', async () => {
    const logs: string[] = [];
    const records: PendingRecord[] = [];
    const previousTokenPath =
      process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = '/placeholder/tokens';
    try {
      await expect(
        serveInboundMessageIngest(
          {
            configFilePath: configFile(),
            projectCode: 'placeholder',
            dryRun: false,
          },
          runner,
          createFactory(logs, records),
        ),
      ).rejects.toThrow(/consecutive authentication failures/);
    } finally {
      if (previousTokenPath === undefined)
        delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
      else
        process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = previousTokenPath;
    }

    expect(logs.join('\n')).toEqual(
      expect.stringContaining('spaces/placeholder'),
    );
    expect(logs.join('\n')).toEqual(expect.stringContaining('404'));
  });
});
