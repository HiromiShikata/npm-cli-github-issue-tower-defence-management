import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import type { InboundPushDelivery } from '../../../domain/usecases/adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from '../../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
import type { CandidateTask } from '../../../domain/entities/inboundMessage/InboundMessage';
import {
  serveInboundMessageIngest,
  type ServeInboundMessageAdapterFactory,
} from './serveInboundMessageIngest';

const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), 'serve-inbound-overlap-'),
);

const configPath = (): string => {
  const criteriaPath = path.join(directory, 'criteria.md');
  fs.writeFileSync(criteriaPath, 'criteria');
  const oauthPath = path.join(directory, 'oauth.json');
  fs.writeFileSync(
    oauthPath,
    JSON.stringify({
      client_id: 'client',
      client_secret: 'secret',
      refresh_token: 'refresh',
    }),
  );
  fs.writeFileSync(path.join(directory, 'tokens.json'), '[]');
  const filePath = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    filePath,
    YAML.stringify({
      claudeCodeOauthTokenListJsonPath: path.join(directory, 'tokens.json'),
      manager: 'manager',
      inboundMessageIngest: {
        stateFilePath: path.join(directory, 'processed.json'),
        stateDirectoryPath: directory,
        triage: { model: 'model' },
        opusCheck: { model: 'model', rulesFilePath: criteriaPath },
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/orgs/example/projects/1',
            taskRepository: 'example/tasks',
            projectUrl: 'https://github.com/users/example/projects/7',
            criteriaFilePath: criteriaPath,
            skipLabelIds: [],
            newTaskLabelNames: [],
            maxNewTasksPer10Minutes: 1,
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
            serviceAccountKeyFilePath: '/unused',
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
            serviceAccountKeyFilePath: '/unused',
            userOAuthCredentialsFilePath: oauthPath,
          },
        },
      },
    }),
  );
  return filePath;
};

const delivery = (
  historyId: string,
  ackId = `ack-${historyId}`,
): InboundPushDelivery => ({
  ackId,
  publishTimeIso: '2026-12-25T00:00:00Z',
  attributes: {},
  dataBase64: Buffer.from(
    JSON.stringify({ emailAddress: 'user@example.com', historyId }),
  ).toString('base64'),
});

const chatDelivery = (messageId: string): InboundPushDelivery => ({
  ackId: `ack-${messageId}`,
  publishTimeIso: '2026-12-25T00:00:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(
    JSON.stringify({
      message: {
        name: `spaces/example/messages/${messageId}`,
        sender: { name: 'users/example', displayName: 'Example Sender' },
        createTime: '2026-12-25T00:00:00Z',
        text: 'Matter update',
        thread: { name: 'spaces/example/threads/example' },
        space: { name: 'spaces/example', spaceType: 'SPACE' },
      },
    }),
  ).toString('base64'),
});

const gmailResource = {
  id: 'message-1',
  threadId: 'thread-1',
  internalDate: String(Date.UTC(2026, 11, 25)),
  labelIds: [],
  payload: {
    headers: [
      { name: 'From', value: 'sender@example.com' },
      { name: 'Subject', value: 'subject' },
    ],
    mimeType: 'text/plain',
    body: { data: Buffer.from('body').toString('base64url') },
  },
};

type Harness = {
  factory: ServeInboundMessageAdapterFactory;
  pullCount: () => number;
  triageCalls: number;
  acknowledgements: Array<{ name: string; ids: string[] }>;
  processed: Set<string>;
};

const harness = (
  pull: (name: string, count: number) => Promise<InboundPushDelivery[]>,
  triage: () => Promise<{
    rawText: string;
    inputTokens: number;
    outputTokens: number;
  }> = async () => ({
    rawText: JSON.stringify({
      judgements: [{ messageId: 'message-1', category: 'ignore' }],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }),
  sleep: (milliseconds: number) => Promise<void> = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  },
): Harness => {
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
    chatBaselineAtIso: '2026-12-24T00:00:00Z',
    recentNewTaskCreatedAtIso: ['2026-12-25T00:00:30Z'],
  };
  const processed = new Set<string>();
  const acknowledgements: Array<{ name: string; ids: string[] }> = [];
  let pulls = 0;
  let triageCalls = 0;
  const factory: ServeInboundMessageAdapterFactory = async () => ({
    pushSubscription: {
      pull: async (name) => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        pulls += 1;
        return pull(name, pulls);
      },
      acknowledge: async (name, ids) => {
        acknowledgements.push({ name, ids });
      },
    },
    gmailApi: {
      listHistoryMessageIds: async () => ({
        kind: 'ok',
        historyId: 'h2',
        messageIds: ['message-1'],
      }),
      listMessageIdsSince: async () => [],
      findThreadIdByRfcMessageId: async () => null,
      currentHistoryId: async () => 'h1',
      getMessage: async () => gmailResource,
      ensureLabelIds: async () => ({ 'no-action': 'label-no-action' }),
      addLabel: async () => undefined,
      renewWatch: async () => ({ expiresAtIso: '2099-01-01T00:00:00Z' }),
    },
    chatSubscriptionApi: {
      ensureSubscription: async () => ({
        name: 'chat',
        expireTimeIso: '2099-01-01T00:00:00Z',
      }),
    },
    stateRepository: {
      load: () => state,
      update: (change) => Object.assign(state, change(state)),
    },
    stallIssueRepository: {
      findOpenStallIssueUrl: async () => null,
      createStallIssue: async () => 'https://github.com/example/tasks/issues/1',
    },
    taskRepository: {
      searchOpenTasksMentioning: async () => [],
      searchOpenTasksRecordingConversation: async () => [],
      findTaskByExactTitleUpdatedSince: async () => null,
      commentOnTask: async () => undefined,
      createTask: async (): Promise<CandidateTask> => ({
        issueUrl: 'https://github.com/example/tasks/issues/1',
        title: 'task',
      }),
    },
    processedStateRepository: {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    },
    triageRepository: {
      runTriage: async () => {
        triageCalls += 1;
        return triage();
      },
    },
    clock: { nowIso: () => '2026-12-25T00:01:00Z' },
    logWriter: { write: () => undefined },
    recordIngestResult: async () => undefined,
    pendingIngestRecordRepository: {
      load: async () => [],
      save: async () => undefined,
    },
    sleep,
  });
  return {
    factory,
    pullCount: () => pulls,
    triageCalls,
    acknowledgements,
    processed,
  };
};

const stopAfterAuthenticationFailures = (count: number): Error =>
  Object.assign(new Error(`invalid_grant ${count}`), { code: 400 });

const signalWithinSeconds = async (signal: Promise<void>): Promise<boolean> =>
  Promise.race([
    signal.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
  ]);

describe('serveInboundMessageIngest overlap', () => {
  afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

  it('pulls the next Gmail batch before the current batch finishes', async () => {
    let triageStarted: (() => void) | undefined;
    const triageHasStarted = new Promise<void>((resolve) => {
      triageStarted = resolve;
    });
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let secondPull: (() => void) | undefined;
    const secondPullIssued = new Promise<void>((resolve) => {
      secondPull = resolve;
    });
    let gmailPulls = 0;
    let triageStartedCount = 0;
    const f = harness(
      async (name) => {
        if (!name.endsWith('/gmail')) return [];
        gmailPulls += 1;
        if (gmailPulls === 1) return [delivery('h1')];
        if (gmailPulls === 2) {
          secondPull?.();
          return [];
        }
        throw stopAfterAuthenticationFailures(gmailPulls);
      },
      async () => {
        triageStartedCount += 1;
        triageStarted?.();
        await blocked;
        return {
          rawText: JSON.stringify({
            judgements: [{ messageId: 'message-1', category: 'ignore' }],
          }),
          inputTokens: 1,
          outputTokens: 1,
        };
      },
    );
    const running = serveInboundMessageIngest(
      { configFilePath: configPath(), projectCode: 'example', dryRun: false },
      { runCommand: jest.fn(), spawnInteractive: jest.fn() },
      f.factory,
    );
    const stopped = running.catch((error: unknown) => error);
    await Promise.race([
      triageHasStarted,
      new Promise<void>((resolve) => setTimeout(resolve, 1000)),
    ]);
    try {
      expect(triageStartedCount).toBe(1);
      await Promise.race([
        secondPullIssued,
        new Promise<void>((resolve) => setTimeout(resolve, 1000)),
      ]);
      expect(gmailPulls).toBeGreaterThanOrEqual(2);
    } finally {
      release?.();
    }
    await stopped;
    expect(gmailPulls).toBeGreaterThanOrEqual(2);
  });

  it('does not acknowledge any delivery when processing the batch fails', async () => {
    let gmailPulls = 0;
    const f = harness(async (name) => {
      if (!name.endsWith('/gmail')) return [];
      gmailPulls += 1;
      if (gmailPulls === 1)
        return [delivery('h1', 'ack-h1'), delivery('h2', 'ack-h2')];
      throw stopAfterAuthenticationFailures(gmailPulls);
    });
    const original = f.factory;
    const failingFactory: ServeInboundMessageAdapterFactory = async (input) => {
      const adapters = await original(input);
      adapters.triageRepository = {
        runTriage: async () => {
          throw new Error('processing failed');
        },
      };
      return adapters;
    };
    const stopped = serveInboundMessageIngest(
      { configFilePath: configPath(), projectCode: 'example', dryRun: false },
      { runCommand: jest.fn(), spawnInteractive: jest.fn() },
      failingFactory,
    ).catch((error: unknown) => error);
    await stopped;
    expect(f.acknowledgements).toEqual([]);
  });

  it('does not pull another burst while the new-task cap wait is active', async () => {
    let releaseCapWait!: () => void;
    let capWaitStarted!: () => void;
    let capWaitReleased = false;
    const capWait = new Promise<void>((resolve) => {
      releaseCapWait = resolve;
    });
    const capWaitHasStarted = new Promise<void>((resolve) => {
      capWaitStarted = resolve;
    });
    const f = harness(
      async (name, count) => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (!capWaitReleased) {
          if (count === 1 && name.endsWith('/gmail')) return [delivery('h1')];
          return [];
        }
        throw stopAfterAuthenticationFailures(count);
      },
      async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: 'message-1',
              category: 'action',
              candidateIssueUrl: 'new',
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      }),
      async () => {
        capWaitStarted();
        await capWait;
      },
    );
    const running = serveInboundMessageIngest(
      { configFilePath: configPath(), projectCode: 'example', dryRun: false },
      { runCommand: jest.fn(), spawnInteractive: jest.fn() },
      f.factory,
    );
    const stopped = running.catch((error: unknown) => error);
    if (!(await signalWithinSeconds(capWaitHasStarted))) {
      releaseCapWait();
      throw new Error('new-task cap wait did not start within 3 seconds');
    }
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const pullCountAfterPendingPullsSettle = f.pullCount();
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(f.pullCount()).toBe(pullCountAfterPendingPullsSettle);
    }
    capWaitReleased = true;
    releaseCapWait();
    const stoppedResult = await stopped;
    expect(stoppedResult).toBeInstanceOf(Error);
    expect(f.pullCount()).toBeGreaterThanOrEqual(
      pullCountAfterPendingPullsSettle,
    );
  });

  it.each(['gmail', 'chat'] as const)(
    'limits %s processing to two overlapping delivery batches',
    async (source) => {
      let releaseProcessing!: () => void;
      let firstProcessingStarted!: () => void;
      const processingGate = new Promise<void>((resolve) => {
        releaseProcessing = resolve;
      });
      const firstProcessingStartedSignal = new Promise<void>((resolve) => {
        firstProcessingStarted = resolve;
      });
      let sourcePulls = 0;
      let markSecondSourcePull!: () => void;
      const secondSourcePull = new Promise<void>((resolve) => {
        markSecondSourcePull = resolve;
      });
      let triageCalls = 0;
      const f = harness(
        async (name) => {
          await new Promise<void>((resolve) => setImmediate(resolve));
          const currentSource = name.endsWith('/gmail') ? 'gmail' : 'chat';
          if (currentSource !== source) return [];
          sourcePulls += 1;
          if (sourcePulls === 2) markSecondSourcePull();
          if (sourcePulls <= 2)
            return [
              source === 'gmail'
                ? delivery(`h${sourcePulls}`)
                : chatDelivery(`m${sourcePulls}`),
            ];
          throw stopAfterAuthenticationFailures(sourcePulls);
        },
        async () => {
          triageCalls += 1;
          if (triageCalls === 1) firstProcessingStarted();
          await processingGate;
          return {
            rawText: JSON.stringify({
              judgements: [
                {
                  messageId:
                    source === 'gmail'
                      ? 'message-1'
                      : 'spaces/example/messages/m1',
                  category: 'ignore',
                },
              ],
            }),
            inputTokens: 1,
            outputTokens: 1,
          };
        },
      );
      const running = serveInboundMessageIngest(
        { configFilePath: configPath(), projectCode: 'example', dryRun: false },
        { runCommand: jest.fn(), spawnInteractive: jest.fn() },
        f.factory,
      );
      const stopped = running.catch((error: unknown) => error);
      if (!(await signalWithinSeconds(firstProcessingStartedSignal))) {
        releaseProcessing();
        throw new Error('first source batch did not start within 3 seconds');
      }
      if (!(await signalWithinSeconds(secondSourcePull))) {
        releaseProcessing();
        throw new Error('second source pull did not start within 3 seconds');
      }
      for (let turn = 0; turn < 10; turn += 1)
        await new Promise<void>((resolve) => setImmediate(resolve));
      expect(sourcePulls).toBe(2);
      releaseProcessing();
      const stoppedResult = await stopped;
      expect(stoppedResult).toBeInstanceOf(Error);
      expect(sourcePulls).toBeGreaterThanOrEqual(2);
    },
  );
});
