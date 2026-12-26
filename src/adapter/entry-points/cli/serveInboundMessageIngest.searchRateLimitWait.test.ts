import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import type { InboundPushDelivery } from '../../../domain/usecases/adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from '../../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
import { serveInboundMessageIngest } from './serveInboundMessageIngest';

const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), 'serve-inbound-rate-limit-wait-'),
);

jest.mock('../../../domain/usecases/ServeInboundMessagesUseCase', () => ({
  ServeInboundMessagesUseCase: class {
    handleGmailDeliveries = jest.fn(async () => undefined);
    handleChatDeliveries = jest.fn(async () => undefined);
    sweepGmail = jest.fn(async () => undefined);
    checkStalls = jest.fn(async () => undefined);
    renewGmailWatchIfNeeded = jest.fn(async () => undefined);
    ensureChatSubscription = jest.fn(async () => undefined);
    newTaskCapWaitMilliseconds = jest.fn(() => 0);
    searchRateLimitWaitMilliseconds = jest.fn(() => 2400000);
    noteFailure = jest.fn();
  },
}));

const writeConfig = (): string => {
  const criteriaFilePath = path.join(directory, 'criteria.md');
  fs.writeFileSync(criteriaFilePath, 'criteria');
  const oauthPath = path.join(directory, 'oauth.json');
  fs.writeFileSync(oauthPath, '{}');
  const configFilePath = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    configFilePath,
    YAML.stringify({
      inboundMessageIngest: {
        stateFilePath: path.join(directory, 'processed.json'),
        stateDirectoryPath: directory,
        opusCheck: { model: 'model', rulesFilePath: criteriaFilePath },
        triage: { model: 'model' },
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/example/tasks/issues/1',
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
            criteriaFilePath,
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
            mailboxAddress: 'user@example.com',
            topicName: 'projects/example/topics/gmail',
            subscriptionName: 'projects/example/subscriptions/gmail',
            serviceAccountKeyFilePath: '/tmp/key',
            userOAuthCredentialsFilePath: oauthPath,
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
            userOAuthCredentialsFilePath: oauthPath,
          },
        },
      },
    }),
  );
  return configFilePath;
};

const nextTurn = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

const delivery: InboundPushDelivery = {
  ackId: 'ack-1',
  publishTimeIso: '2026-12-25T00:00:00Z',
  attributes: {},
  dataBase64: Buffer.from('{}').toString('base64'),
};

describe('serveInboundMessageIngest search rate-limit wait', () => {
  afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

  it('pulls Chat and Gmail again without sleeping for the search window', async () => {
    const pullCounts = { chat: 0, gmail: 0 };
    const sleepCalls: number[] = [];
    const state: InboundServeState = {
      serviceStartedAtIso: '2026-12-25T00:00:00Z',
      gmailHistoryId: 'h0',
      gmailLastSuccessAtIso: null,
      gmailMessagesListedAtIso: null,
      chatLastSuccessAtIso: null,
      gmailWatchExpiresAtIso: null,
      chatSubscriptionName: null,
      chatSubscriptionExpiresAtIso: null,
      lastSweepAtIso: null,
      chatBaselineAtIso: null,
      recentNewTaskCreatedAtIso: [],
    };
    const factory = async () => ({
      pushSubscription: {
        pull: async (name: string) => {
          const source = name.endsWith('/gmail') ? 'gmail' : 'chat';
          pullCounts[source] += 1;
          if (pullCounts[source] >= 3)
            throw Object.assign(new Error('invalid_grant: token revoked'), {
              code: 400,
            });
          await nextTurn();
          return [delivery];
        },
        acknowledge: async () => undefined,
      },
      gmailApi: {
        listHistoryMessageIds: async () => ({
          kind: 'ok' as const,
          historyId: 'h1',
          messageIds: [],
        }),
        listMessageIdsSince: async () => [],
        findThreadIdByRfcMessageId: async () => null,
        currentHistoryId: async () => 'h1',
        getMessage: async () => null,
        ensureLabelIds: async () => ({}),
        addLabel: async () => undefined,
        renewWatch: async () => ({ expiresAtIso: '2099-01-01T00:00:00Z' }),
      },
      chatSubscriptionApi: {
        ensureSubscription: async () => ({
          name: 'subscriptions/chat',
          expireTimeIso: '2099-01-01T00:00:00Z',
        }),
      },
      stateRepository: {
        load: () => state,
        update: () => state,
      },
      stallIssueRepository: {
        findOpenStallIssueUrl: async () => null,
        createStallIssue: async () => 'https://example.invalid/stall',
      },
      taskRepository: {
        searchOpenTasksMentioning: async () => [],
        searchOpenTasksMentioningAny: async () => [],
        searchOpenTasksRecordingConversation: async () => [],
        searchOpenTasksMentioningSentMessages: async () => [],
        findTaskByExactTitleUpdatedSince: async () => null,
        commentOnTask: async () => undefined,
        createTask: async () => ({
          issueUrl: 'https://example.invalid/task',
          title: 'task',
        }),
      },
      processedStateRepository: {
        isProcessed: async () => false,
        markProcessed: async () => undefined,
      },
      triageRepository: {
        runTriage: async () => ({
          rawText: JSON.stringify({ judgements: [] }),
          inputTokens: 0,
          outputTokens: 0,
        }),
      },
      clock: { nowIso: () => '2026-12-25T00:00:00Z' },
      logWriter: { write: () => undefined },
      recordIngestResult: async () => undefined,
      pendingIngestRecordRepository: {
        load: async () => [],
        save: async () => undefined,
      },
      sleep: async (milliseconds: number) => {
        sleepCalls.push(milliseconds);
        await nextTurn();
      },
    });

    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        { runCommand: jest.fn(), spawnInteractive: jest.fn() },
        factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);

    expect(pullCounts.chat).toBeGreaterThanOrEqual(2);
    expect(pullCounts.gmail).toBeGreaterThanOrEqual(2);
    expect(sleepCalls.every((milliseconds) => milliseconds < 2400000)).toBe(
      true,
    );
  });
});
