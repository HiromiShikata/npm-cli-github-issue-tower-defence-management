import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import { NodeFileInboundStageTimingWriter } from '../../repositories/NodeFileInboundStageTimingWriter';
import { serveInboundMessageIngest } from './serveInboundMessageIngest';

jest.mock('../../../domain/usecases/ServeInboundMessagesUseCase', () => ({
  ServeInboundMessagesUseCase: class {
    constructor(
      private readonly dependencies: {
        stageTimingWriter?: { write: (line: string) => void };
        logWriter: { write: (line: string) => void };
      },
    ) {}
    handleGmailDeliveries = jest.fn(
      async (
        deliveries: unknown[],
        pullTiming: { pullStartedAtIso: string; pullEndedAtIso: string },
      ) => {
        this.dependencies.stageTimingWriter?.write(
          `${JSON.stringify({
            source: 'gmail',
            messageId: 'm1',
            deliveryCount: deliveries.length,
            ...pullTiming,
          })}\n`,
        );
        this.dependencies.logWriter.write('processed m1');
      },
    );
    handleChatDeliveries = jest.fn(async () => undefined);
    sweepGmail = jest.fn(async () => undefined);
    checkStalls = jest.fn(async () => undefined);
    renewGmailWatchIfNeeded = jest.fn(async () => undefined);
    ensureChatSubscription = jest.fn(async () => undefined);
    newTaskCapWaitMilliseconds = jest.fn(() => 0);
    searchRateLimitWaitMilliseconds = jest.fn(() => 0);
  },
}));

jest.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: class {
        setCredentials(): void {}
      },
      GoogleAuth: class {},
    },
    gmail: () => ({}),
    pubsub: () => ({}),
    workspaceevents: () => ({}),
    chat: () => ({}),
  },
}));
jest.mock('./googleServiceAccountClient', () => ({
  googleServiceAccountClient: jest.fn(() => ({})),
}));
jest.mock('./projectConfig', () => ({
  loadConfigFile: jest.fn(() => ({ manager: 'manager' })),
}));
jest.mock('./inboundAssigneeLogin', () => ({
  inboundAssigneeLoginOf: jest.fn(() => 'manager'),
}));
jest.mock('../../repositories/GmailInboundApi', () => ({
  GmailInboundApi: class {
    listHistoryMessageIds = jest.fn(async () => ({
      kind: 'ok' as const,
      historyId: 'h1',
      messageIds: ['m1'],
    }));
    listMessageIdsSince = jest.fn(async () => []);
    findThreadIdByRfcMessageId = jest.fn(async () => null);
    currentHistoryId = jest.fn(async () => 'h1');
    getMessage = jest.fn(async () => ({
      id: 'm1',
      threadId: 't1',
      internalDate: String(Date.UTC(2026, 11, 13)),
      labelIds: [],
      payload: {
        headers: [
          { name: 'From', value: 'sender@example.com' },
          { name: 'Subject', value: 'SMS 090-1234-5678' },
        ],
        mimeType: 'text/plain',
        body: { data: Buffer.from('body').toString('base64url') },
      },
    }));
    ensureLabelIds = jest.fn(async () => ({}));
    addLabel = jest.fn(async () => undefined);
    renewWatch = jest.fn(async () => ({
      expiresAtIso: '2099-01-01T00:00:00Z',
    }));
  },
}));
jest.mock('../../repositories/GoogleChatInboundSubscriptionApi', () => ({
  GoogleChatInboundSubscriptionApi: class {
    ensureSubscription = jest.fn(async () => ({
      name: 'subscriptions/chat',
      expireTimeIso: '2099-01-01T00:00:00Z',
    }));
  },
}));
jest.mock('../../repositories/GooglePubSubInboundPushSubscription', () => ({
  GooglePubSubInboundPushSubscription: class {
    pull = jest.fn(async (name: string) =>
      name.endsWith('/gmail') ? [notification] : [],
    );
    acknowledge = jest.fn(async () => undefined);
  },
}));
jest.mock('../../repositories/NodeFileInboundServeStateRepository', () => ({
  NodeFileInboundServeStateRepository: class {
    state = {
      serviceStartedAtIso: '2026-12-12T00:00:00Z',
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
    load = jest.fn(() => this.state);
    update = jest.fn(() => this.state);
  },
}));
jest.mock('../../repositories/NodeFileInboundProcessedStateRepository', () => ({
  NodeFileInboundProcessedStateRepository: class {
    isProcessed = jest.fn(async () => false);
    markProcessed = jest.fn(async () => undefined);
  },
}));
jest.mock(
  '../../repositories/NodeFileInboundPendingIngestRecordRepository',
  () => ({
    NodeFileInboundPendingIngestRecordRepository: class {
      load = jest.fn(async () => []);
      save = jest.fn(async () => undefined);
    },
  }),
);
jest.mock('../../repositories/GhCliInboundStallIssueRepository', () => ({
  GhCliInboundStallIssueRepository: class {
    findOpenStallIssueUrl = jest.fn(async () => null);
    createStallIssue = jest.fn(async () => 'https://example.invalid/stall');
  },
}));
jest.mock('../../repositories/GhCliInboundTaskRepository', () => ({
  GhCliInboundTaskRepository: class {
    searchOpenTasksMentioning = jest.fn(async () => []);
    searchOpenTasksRecordingConversation = jest.fn(async () => []);
    searchOpenTasksMentioningSentMessages = jest.fn(async () => []);
    findTaskByExactTitleUpdatedSince = jest.fn(async () => null);
    commentOnTask = jest.fn(async () => undefined);
    createTask = jest.fn(async () => ({
      issueUrl: 'https://example.invalid/task',
      title: 'task',
    }));
  },
}));
jest.mock('../../repositories/ClaudeCliInboundTriageRepository', () => ({
  ClaudeCliInboundTriageRepository: class {
    runTriage = jest.fn(async () => ({
      rawText: JSON.stringify({
        judgements: [{ messageId: 'm1', category: 'ignore' }],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));
  },
}));
jest.mock('../../repositories/OauthTokenSelectForTriage', () => ({
  OauthTokenSelectForTriage: class {},
}));
jest.mock('./inboundOperations', () => {
  const actual = jest.requireActual<typeof import('./inboundOperations')>(
    './inboundOperations',
  );
  return {
    ...actual,
    createServeIngestRecorder: jest.fn(() => jest.fn(async () => undefined)),
    issueStatusRepositoryOf: jest.fn(() => undefined),
    nextActionRepositoryOf: jest.fn(() => undefined),
    projectOf: jest.fn(() => ({
      operations: { projectUrl: 'https://example.invalid/project' },
    })),
    threadAnswerRepositoryOf: jest.fn(() => undefined),
  };
});

const notification = {
  ackId: 'ack-h1',
  publishTimeIso: '2026-12-13T00:00:00Z',
  attributes: {},
  dataBase64: Buffer.from(
    JSON.stringify({ emailAddress: 'user@example.com', historyId: 'h1' }),
  ).toString('base64'),
};

const writeConfig = (directory: string): string => {
  const criteriaFilePath = path.join(directory, 'criteria.md');
  fs.writeFileSync(criteriaFilePath, 'criteria');
  const oauthPath = path.join(directory, 'oauth.json');
  fs.writeFileSync(
    oauthPath,
    JSON.stringify({
      client_id: 'id',
      client_secret: 'secret',
      refresh_token: 'token',
    }),
  );
  const stateDirectoryPath = path.join(directory, 'state');
  fs.mkdirSync(stateDirectoryPath);
  const configFilePath = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    configFilePath,
    YAML.stringify({
      inboundMessageIngest: {
        stateDirectoryPath,
        opusCheck: { model: 'model', rulesFilePath: criteriaFilePath },
        stateFilePath: path.join(directory, 'processed.json'),
        triage: { model: 'model' },
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/users/example/projects/1',
            taskRepository: 'example/tasks',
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

const runServe = async (configFilePath: string): Promise<string[]> => {
  const output: string[] = [];
  const write = jest
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk) => {
      output.push(String(chunk));
      return true;
    });
  try {
    await serveInboundMessageIngest(
      { configFilePath, projectCode: 'example', dryRun: true },
      { runCommand: jest.fn(), spawnInteractive: jest.fn() },
    );
  } finally {
    write.mockRestore();
  }
  return output;
};

describe('serveInboundMessageIngest stage timing wiring', () => {
  it('writes one stage timing line under stateDirectoryPath and preserves stdout output', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-stage-'));
    const configFilePath = writeConfig(directory);
    process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = path.join(
      directory,
      'tokens.json',
    );
    const writer = jest
      .spyOn(NodeFileInboundStageTimingWriter.prototype, 'write')
      .mockImplementation(() => undefined);
    const outputWithoutTiming = await runServe(configFilePath);
    writer.mockRestore();
    const outputWithTiming = await runServe(configFilePath);
    try {
      const timingPath = path.join(
        directory,
        'state',
        'inbound-stage-timing.jsonl',
      );
      const lines = fs.readFileSync(timingPath, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toEqual(
        expect.objectContaining({
          source: 'gmail',
          messageId: 'm1',
          deliveryCount: 1,
        }),
      );
      const timingLine = lines[0];
      if (timingLine === undefined) throw new Error('Expected timing line');
      expect(timingLine).toMatch(/"pullStartedAtIso":"[^"]+"/);
      expect(timingLine).toMatch(/"pullEndedAtIso":"[^"]+"/);
      expect(outputWithTiming).toEqual(outputWithoutTiming);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
