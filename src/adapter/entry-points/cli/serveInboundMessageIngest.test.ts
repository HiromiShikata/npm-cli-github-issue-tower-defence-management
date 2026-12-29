import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import type { InboundPushDelivery } from '../../../domain/usecases/adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from '../../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
import type { InboundIssueStatusRepository } from '../../../domain/usecases/adapter-interfaces/InboundIssueStatusRepository';
import type {
  CandidateTask,
  InboundMessage,
} from '../../../domain/entities/inboundMessage/InboundMessage';
import type { CounterpartyKey } from '../../../domain/services/inboundMessage/inboundCounterpartyKey';
import type { InboundCounterpartyKeyRules } from '../../../domain/entities/inboundMessage/InboundCounterpartyKeyRules';
import { InboundSearchRateLimitError } from '../../../domain/services/inboundMessage/inboundSearchRateLimit';
import type { InboundMessageOutcome } from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import type { SentMessage } from '../../../domain/services/inboundMessage/inboundSentMessageOwner';
import type { CounterpartyRecordTask } from '../../../domain/services/inboundMessage/inboundCounterpartyKey';
import {
  serveInboundMessageIngest,
  type ServeInboundMessageAdapterFactory,
} from './serveInboundMessageIngest';
import { withDistinctiveNameExtraction } from '../../../domain/usecases/inboundTriageTestHelper';
import * as githubAppTokenMinter from './githubAppTokenMinter';
import * as inboundOperations from './inboundOperations';
import { GooglePubSubInboundPushSubscription } from '../../repositories/GooglePubSubInboundPushSubscription';
import { NodeFileInboundThreadAnswerRepository } from '../../repositories/NodeFileInboundThreadAnswerRepository';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-inbound-'));
const originalTokenPath = process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
beforeEach(() => {
  process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = '/tmp/test-tokens.json';
});
afterAll(() => {
  if (originalTokenPath === undefined)
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
  else process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = originalTokenPath;
  fs.rmSync(directory, { recursive: true, force: true });
});

const writeConfig = (
  tokenListJsonPath?: string,
  githubAppPrivateKeyPaths?: string[],
  workNeedGate?: {
    skillsDirectoryPath: string;
  },
  counterpartyRules = false,
  ownerReplyConfigured = false,
): string => {
  const criteria = path.join(directory, 'criteria.md');
  fs.writeFileSync(criteria, 'criteria');
  const oauthFile = path.join(directory, 'oauth.json');
  fs.writeFileSync(
    oauthFile,
    JSON.stringify({
      client_id: 'client',
      client_secret: 'secret',
      refresh_token: 'refresh',
    }),
  );
  const file = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    file,
    YAML.stringify({
      ...(tokenListJsonPath === undefined
        ? {}
        : { claudeCodeOauthTokenListJsonPath: tokenListJsonPath }),
      ...(githubAppPrivateKeyPaths === undefined
        ? {}
        : { githubAppPrivateKeyPaths }),
      manager: 'example-manager',
      inboundMessageIngest: {
        stateFilePath: path.join(directory, 'processed.json'),
        stateDirectoryPath: directory,
        opusCheck: { model: 'model', rulesFilePath: criteria },
        triage: { model: 'model' },
        ...(counterpartyRules
          ? {
              counterpartyKeyRules: {
                serviceDomains: ['service-a.example'],
                portalRelayDomains: ['portal-relay.example'],
                dealNumberSubjectPatterns: ['^Deal No\\. (\\d+)$'],
              },
            }
          : {}),
        ...(workNeedGate === undefined
          ? {}
          : {
              workNeedGate: {
                model: 'gate-model',
                ...workNeedGate,
              },
            }),
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/orgs/example/projects/1',
            taskRepository: 'example/tasks',
            criteriaFilePath: criteria,
            skipLabelIds: [],
            newTaskLabelNames: [],
          },
        ],
        ownerSenderIds: ['users/1'],
        ...(ownerReplyConfigured
          ? {
              ownerReplyTask: { bodyNote: 'Owner reply task note' },
              interimReply: { dueCommentTemplate: 'Due {dueAtIso}' },
            }
          : {}),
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
            userOAuthCredentialsFilePath: oauthFile,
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
            userOAuthCredentialsFilePath: oauthFile,
          },
        },
      },
    }),
  );
  return file;
};

const gmailMessage = {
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
};

const notification = (historyId: string): InboundPushDelivery => ({
  ackId: `ack-${historyId}`,
  publishTimeIso: '2026-12-13T00:00:00Z',
  attributes: {},
  dataBase64: Buffer.from(
    JSON.stringify({ emailAddress: 'user@example.com', historyId }),
  ).toString('base64'),
});

const nextTurn = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

type PendingRecord = {
  outcomes: InboundMessageOutcome[];
  messages: InboundMessage[];
  nowIso: string;
};

const fakes = (
  pull: (name: string) => Promise<InboundPushDelivery[]>,
  recentNewTaskCreatedAtIso: string[] = [],
  beforeLoad: () => void = () => undefined,
  searchOpenTasksMentioning: () => Promise<CandidateTask[]> = async () => [],
  searchOpenTasksRecordingConversation: () => Promise<
    CandidateTask[]
  > = async () => [],
  listSentMessagesInThread: (
    threadId: string,
  ) => Promise<SentMessage[]> = async () => [],
  searchOpenTasksMentioningSentMessages: (
    searchScope: { taskRepository: string; projectUrl: string },
    sentMessages: SentMessage[],
  ) => Promise<CandidateTask[]> = async () => [],
  searchOpenTasksRecordingCounterpartyKeys: (
    _searchScope: { taskRepository: string; projectUrl: string },
    _keys: readonly CounterpartyKey[],
    _ownDomains: readonly string[],
    _rules: InboundCounterpartyKeyRules,
  ) => Promise<CounterpartyRecordTask[]> = async () => [],
  messageOverrides: Partial<typeof gmailMessage> = {},
  processedKeys: Set<string> = new Set<string>(),
  chatSpaceLookup?: (spaceName: string) => Promise<boolean>,
  messageIds: string[] = ['m1'],
  messageBodies: Record<string, string> = { m1: 'body' },
  markProcessed: (keys: string[]) => Promise<void> = async (keys) => {
    keys.forEach((key) => processedKeys.add(key));
  },
  issueStatusRepository?: InboundIssueStatusRepository,
  ownerReplyTask?: { bodyNote: string },
  messageOverridesById: Record<string, Partial<typeof gmailMessage>> = {},
  searchOpenTasksRecordingSender: (
    _project: { taskRepository: string; projectUrl: string },
    _senderAddress: string,
  ) => Promise<CandidateTask[]> = async () => [],
) => {
  const message = { ...gmailMessage, ...messageOverrides };
  const messages = new Map(
    messageIds.map((messageId) => {
      const messageOverride = messageOverridesById[messageId] ?? {};
      return [
        messageId,
        {
          ...gmailMessage,
          ...messageOverrides,
          ...messageOverride,
          id: messageId,
          payload: {
            ...gmailMessage.payload,
            ...messageOverrides.payload,
            ...messageOverride.payload,
            body: {
              data: Buffer.from(messageBodies[messageId] ?? 'body').toString(
                'base64url',
              ),
            },
          },
        },
      ];
    }),
  );
  const logs: string[] = [];
  const acked: Array<{ name: string; ids: string[] }> = [];
  const labels: string[] = [];
  const triageRun = jest.fn().mockResolvedValue({
    rawText: JSON.stringify({
      judgements: [{ messageId: 'm1', category: 'ignore' }],
    }),
    inputTokens: 3,
    outputTokens: 1,
  });
  const renewWatch = jest
    .fn()
    .mockResolvedValue({ expiresAtIso: '2099-01-01T00:00:00Z' });
  let serveState: InboundServeState = {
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
    recentNewTaskCreatedAtIso,
  };
  const sleepCalls: number[] = [];
  const recordIngestResult = jest.fn().mockResolvedValue(undefined);
  const commentOnTask = jest.fn(async () => undefined);
  const createTask = jest.fn(async (task: { title: string }) => ({
    issueUrl: 'https://github.com/example/tasks/issues/9',
    title: task.title,
  }));
  const pendingRecords: PendingRecord[] = [];
  const pendingIngestRecordRepository = {
    load: jest.fn(async (): Promise<PendingRecord[]> => pendingRecords),
    save: jest.fn(async (records: PendingRecord[]): Promise<void> => {
      pendingRecords.splice(0, pendingRecords.length, ...records);
    }),
  };
  const factory: ServeInboundMessageAdapterFactory = async (input) => {
    expect(input.processedStateFilePath).toBe(
      path.join(directory, 'processed.json'),
    );
    return {
      pushSubscription: {
        pull: async (name) => {
          await nextTurn();
          return pull(name);
        },
        acknowledge: async (name, ids) => {
          if (ids.length === 0 || ids.includes(''))
            throw new Error('empty ack id');
          acked.push({ name, ids });
        },
      },
      gmailApi: {
        listHistoryMessageIds: async () => ({
          kind: 'ok',
          historyId: 'h2',
          messageIds,
        }),
        listMessageIdsSince: async () => [],
        findThreadIdByRfcMessageId: async () => null,
        currentHistoryId: async () => 'h1',
        getMessage: async (messageId) =>
          messageIds.length === 1
            ? message
            : (messages.get(messageId) ?? message),
        ensureLabelIds: async (names) =>
          Object.fromEntries(names.map((n) => [n, `id-${n}`])),
        addLabel: async (_id, labelId) => {
          labels.push(labelId);
        },
        renewWatch,
        listSentMessagesInThread,
      },
      chatSubscriptionApi: {
        ensureSubscription: async () => ({
          name: 'subscriptions/chat',
          expireTimeIso: '2099-01-01T00:00:00Z',
        }),
      },
      ...(chatSpaceLookup === undefined
        ? {}
        : { chatSpaceRepository: { isDirectMessageSpace: chatSpaceLookup } }),
      stateRepository: {
        load: () => {
          beforeLoad();
          return serveState;
        },
        update: (change) => {
          serveState = { ...serveState, ...change(serveState) };
          return serveState;
        },
      },
      stallIssueRepository: {
        findOpenStallIssueUrl: async () => null,
        createStallIssue: async () =>
          'https://github.com/example/tasks/issues/1',
      },
      taskRepository: {
        searchOpenTasksMentioning,
        searchOpenTasksRecordingConversation,
        searchOpenTasksRecordingSender,
        searchOpenTasksMentioningSentMessages,
        searchOpenTasksRecordingCounterpartyKeys,
        findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
        commentOnTask,
        createTask,
      },
      processedStateRepository: {
        isProcessed: async (key) => processedKeys.has(key),
        markProcessed,
      },
      triageRepository: {
        runTriage: withDistinctiveNameExtraction(triageRun),
      },
      clock: { nowIso: () => '2026-12-13T00:01:00Z' },
      logWriter: { write: (line) => logs.push(line) },
      recordIngestResult,
      commentOnTask,
      pendingIngestRecordRepository,
      ...(issueStatusRepository === undefined ? {} : { issueStatusRepository }),
      ...(ownerReplyTask === undefined ? {} : { ownerReplyTask }),
      ownerSenderIds: ['users/1'],
      threadAnswerRepository: new NodeFileInboundThreadAnswerRepository(
        path.join(directory, 'thread-answers.json'),
      ),
      sleep: async (milliseconds) => {
        sleepCalls.push(milliseconds);
        await nextTurn();
      },
    };
  };
  return {
    factory,
    logs,
    acked,
    labels,
    triageRun,
    recordIngestResult,
    commentOnTask,
    createTask,
    sleepCalls,
    state: () => serveState,
  };
};

const runner = { runCommand: jest.fn(), spawnInteractive: jest.fn() };

describe('serveInboundMessageIngest', () => {
  it('forwards parsed counterparty rules to the counterparty record query', async () => {
    const queriedRules: unknown[] = [];
    let gmailPulls = 0;
    const f = fakes(
      async (name) => {
        if (!name.endsWith('/gmail')) return [];
        gmailPulls += 1;
        if (gmailPulls === 1) return [notification('h-rules')];
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      },
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async (_repository, _keys, _domains, rules) => {
        queriedRules.push(rules);
        return [];
      },
      {
        payload: {
          ...gmailMessage.payload,
          headers: [
            { name: 'From', value: 'sender@service-a.example' },
            { name: 'Subject', value: 'Deal No. 42' },
          ],
        },
      },
    );
    f.triageRun.mockResolvedValue({
      rawText: JSON.stringify({
        judgements: [{ messageId: 'm1', category: 'action' }],
      }),
      inputTokens: 1,
      outputTokens: 1,
    });
    const configFilePath = writeConfig(undefined, undefined, undefined, true);

    await expect(
      serveInboundMessageIngest(
        { configFilePath, projectCode: 'example', dryRun: false },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);

    expect(queriedRules).toEqual([
      expect.objectContaining({
        serviceDomains: ['service-a.example'],
        portalRelayDomains: ['portal-relay.example'],
        dealNumberSubjectPatterns: [/^Deal No\. (\d+)$/],
      }),
    ]);
  });
  it('rejects configuration without inboundMessageIngest.serve before starting loops', async () => {
    await expect(
      serveInboundMessageIngest(
        { configFilePath: '/missing', projectCode: 'example', dryRun: true },
        runner,
      ),
    ).rejects.toThrow();
  });

  it('wires pull, triage, label, ack and state, then exits non-zero after repeated authentication failures', async () => {
    let gmailPulls = 0;
    const f = fakes(async (name) => {
      if (name.endsWith('/gmail')) {
        gmailPulls += 1;
        if (gmailPulls === 1) return [notification('h1')];
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      }
      return [];
    });
    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(f.acked).toEqual([
      { name: 'projects/example/subscriptions/gmail', ids: ['ack-h1'] },
    ]);
    expect(f.labels).toEqual(['id-no-action']);
    expect(f.state().gmailHistoryId).toBe('h2');
    expect(f.state().chatLastSuccessAtIso).toBe('2026-12-13T00:01:00Z');
    expect(f.logs.join('\n')).toContain('m1');
    expect(f.recordIngestResult).toHaveBeenCalledWith({
      outcomes: [{ messageKey: 'gmail:m1', outcome: 'ignored' }],
      messages: [
        expect.objectContaining({ messageId: 'm1', channel: 'gmail' }),
      ],
      nowIso: '2026-12-13T00:01:00Z',
    });
  });

  it('counts authentication failures thrown by Gmail batch handling', async () => {
    let gmailPulls = 0;
    const f = fakes(async (name) => {
      if (!name.endsWith('/gmail')) return [];
      gmailPulls += 1;
      if (gmailPulls <= 7) return [notification(`h${gmailPulls}`)];
      throw Object.assign(new Error('invalid_grant: token revoked'), {
        code: 400,
      });
    });
    f.recordIngestResult.mockRejectedValue(
      Object.assign(new Error('invalid_grant: token revoked'), { code: 400 }),
    );

    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(gmailPulls).toBeGreaterThanOrEqual(5);
    expect(gmailPulls).toBeLessThanOrEqual(7);
  });

  it('does not post the same trusted-counterparty delivery again after the serve loop restarts', async () => {
    const persistedProcessedKeys = new Set<string>();
    const tokenListJsonPath = path.join(directory, 'thread-answer-tokens.json');
    fs.writeFileSync(tokenListJsonPath, '[]');
    const gmailDelivery = notification('h-trusted');
    const trustedTask: CounterpartyRecordTask = {
      issueUrl: 'https://github.com/example/tasks/issues/7',
      title: 'Example counterparty task',
      recordedCounterpartyKeys: [
        {
          key: { kind: 'emailAddress', value: 'person@company.example' },
          recordedAtIso: '2026-12-12T00:00:00Z',
        },
      ],
      replies: [],
    };
    let firstGmailPulls = 0;
    const first = fakes(
      async (name) => {
        if (!name.endsWith('/gmail')) return [];
        if (firstGmailPulls++ === 0) return [gmailDelivery];
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      },
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => [trustedTask],
      {
        payload: {
          ...gmailMessage.payload,
          headers: [{ name: 'From', value: 'person@company.example' }],
        },
      },
      persistedProcessedKeys,
    );
    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(
            tokenListJsonPath,
            undefined,
            undefined,
            true,
          ),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        first.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(first.triageRun).not.toHaveBeenCalled();
    expect(first.commentOnTask).toHaveBeenCalledTimes(1);

    let secondGmailPulls = 0;
    const second = fakes(
      async (name) => {
        if (!name.endsWith('/gmail')) return [];
        if (secondGmailPulls++ === 0) return [gmailDelivery];
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      },
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => [trustedTask],
      {
        payload: {
          ...gmailMessage.payload,
          headers: [{ name: 'From', value: 'person@company.example' }],
        },
      },
      persistedProcessedKeys,
    );
    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(
            tokenListJsonPath,
            undefined,
            undefined,
            true,
          ),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        second.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(second.triageRun).not.toHaveBeenCalled();
    expect(second.commentOnTask).not.toHaveBeenCalled();
  }, 120000);

  it('does not repost a trusted-counterparty message saved before a later batch cutoff', async () => {
    const processedKeys = new Set<string>();
    let firstPull = true;
    const first = fakes(
      async (name) => {
        if (!name.endsWith('/gmail')) return [];
        if (firstPull) {
          firstPull = false;
          return [notification('h-cutoff')];
        }
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      },
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => [
        {
          issueUrl: 'https://github.com/example/tasks/issues/7',
          title: 'Example counterparty task',
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailAddress', value: 'person@company.example' },
              recordedAtIso: '2026-12-12T00:00:00Z',
            },
          ],
          replies: [],
        },
      ],
      {
        payload: {
          ...gmailMessage.payload,
          headers: [{ name: 'From', value: 'person@company.example' }],
        },
      },
      processedKeys,
      undefined,
      ['m1', 'm2'],
      { m1: 'first body', m2: 'second body' },
      async (keys) => {
        if (keys.includes('gmail:m2'))
          throw new Error('simulated later cutoff');
        keys.forEach((key) => processedKeys.add(key));
      },
    );
    first.triageRun.mockResolvedValue({
      rawText: JSON.stringify({
        judgements: [
          { messageId: 'm1', category: 'action' },
          { messageId: 'm2', category: 'action' },
        ],
      }),
      inputTokens: 3,
      outputTokens: 1,
    });

    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        first.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);

    expect(first.commentOnTask).toHaveBeenCalledTimes(2);
    expect(processedKeys).toContain('gmail:m1');

    let secondPull = true;
    const second = fakes(
      async (name) => {
        if (!name.endsWith('/gmail')) return [];
        if (secondPull) {
          secondPull = false;
          return [notification('h-cutoff')];
        }
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      },
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => [
        {
          issueUrl: 'https://github.com/example/tasks/issues/7',
          title: 'Example counterparty task',
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailAddress', value: 'person@company.example' },
              recordedAtIso: '2026-12-12T00:00:00Z',
            },
          ],
          replies: [],
        },
      ],
      {
        payload: {
          ...gmailMessage.payload,
          headers: [{ name: 'From', value: 'person@company.example' }],
        },
      },
      processedKeys,
      undefined,
      ['m1', 'm2'],
      { m1: 'first body', m2: 'second body' },
    );
    second.triageRun.mockResolvedValue({
      rawText: JSON.stringify({
        judgements: [
          { messageId: 'm1', category: 'action' },
          { messageId: 'm2', category: 'action' },
        ],
      }),
      inputTokens: 3,
      outputTokens: 1,
    });

    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        second.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);

    expect(second.commentOnTask).toHaveBeenCalledTimes(1);
  }, 120000);

  it('does not repost an owner reply saved before a later batch cutoff', async () => {
    const processedKeys = new Set<string>();
    const ownerHeldIssueUrl = 'https://github.com/example/tasks/issues/11';
    const issueStatusRepository: InboundIssueStatusRepository = {
      readIssueStatus: jest.fn(async () => ({
        status: 'Todo by human',
        isClosed: false,
      })),
      updateIssueStatus: jest.fn(async () => undefined),
    };
    let firstPull = true;
    const first = fakes(
      async (name) => {
        if (!name.endsWith('/gmail')) return [];
        if (firstPull) {
          firstPull = false;
          return [notification('h-owner-cutoff')];
        }
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      },
      [],
      undefined,
      async () => [{ issueUrl: ownerHeldIssueUrl, title: 'Owner-held task' }],
      async () => [{ issueUrl: ownerHeldIssueUrl, title: 'Owner-held task' }],
      undefined,
      undefined,
      undefined,
      {
        payload: {
          ...gmailMessage.payload,
          headers: [
            { name: 'From', value: 'users/1' },
            { name: 'Subject', value: 'SMS 090-1234-5678 Owner-held task' },
          ],
        },
      },
      processedKeys,
      undefined,
      ['m1', 'm2'],
      { m1: 'owner reply', m2: 'later message' },
      async (keys) => {
        if (keys.includes('gmail:m2'))
          throw new Error('simulated later cutoff');
        keys.forEach((key) => processedKeys.add(key));
      },
      issueStatusRepository,
      { bodyNote: 'Owner reply task note' },
      {
        m2: {
          payload: {
            ...gmailMessage.payload,
            headers: [{ name: 'From', value: 'person@example.com' }],
          },
        },
      },
      async () => [{ issueUrl: ownerHeldIssueUrl, title: 'Owner-held task' }],
    );
    first.triageRun.mockResolvedValue({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: 'm1',
            category: 'action',
            candidateIssueUrl: ownerHeldIssueUrl,
          },
          { messageId: 'm2', category: 'ignore' },
        ],
      }),
      inputTokens: 3,
      outputTokens: 1,
    });

    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(
            undefined,
            undefined,
            undefined,
            false,
            true,
          ),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        first.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);

    expect(first.commentOnTask).toHaveBeenCalledWith(
      ownerHeldIssueUrl,
      expect.any(String),
    );
    expect(processedKeys).toContain('gmail:m1');

    let secondPull = true;
    const second = fakes(
      async (name) => {
        if (!name.endsWith('/gmail')) return [];
        if (secondPull) {
          secondPull = false;
          return [notification('h-owner-cutoff')];
        }
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      },
      [],
      undefined,
      async () => [{ issueUrl: ownerHeldIssueUrl, title: 'Owner-held task' }],
      async () => [{ issueUrl: ownerHeldIssueUrl, title: 'Owner-held task' }],
      undefined,
      undefined,
      undefined,
      {
        payload: {
          ...gmailMessage.payload,
          headers: [
            { name: 'From', value: 'users/1' },
            { name: 'Subject', value: 'Owner-held task' },
          ],
        },
      },
      processedKeys,
      undefined,
      ['m1', 'm2'],
      { m1: 'owner reply', m2: 'later message' },
      undefined,
      issueStatusRepository,
      { bodyNote: 'Owner reply task note' },
      {
        m2: {
          payload: {
            ...gmailMessage.payload,
            headers: [{ name: 'From', value: 'person@example.com' }],
          },
        },
      },
      async () => [{ issueUrl: ownerHeldIssueUrl, title: 'Owner-held task' }],
    );
    second.triageRun.mockResolvedValue(first.triageRun.mock.results[0]?.value);

    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(
            undefined,
            undefined,
            undefined,
            false,
            true,
          ),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        second.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);

    expect(second.commentOnTask).not.toHaveBeenCalledWith(
      ownerHeldIssueUrl,
      expect.any(String),
    );
  }, 120000);

  it('waits for the rate-limit window when Gmail batch handling is rate limited', async () => {
    let gmailPulls = 0;
    const f = fakes(async (name) => {
      if (!name.endsWith('/gmail')) return [];
      gmailPulls += 1;
      if (gmailPulls === 1) return [notification('h1')];
      throw Object.assign(new Error('invalid_grant: token revoked'), {
        code: 400,
      });
    });
    f.recordIngestResult.mockRejectedValue(
      Object.assign(new Error('Quota exceeded: rate limit exceeded'), {
        code: 403,
        response: {
          status: 403,
          data: { error: { errors: [{ reason: 'rateLimitExceeded' }] } },
        },
      }),
    );

    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(f.sleepCalls).toContain(60000);
  });

  it('skips task creation when the configured work-need gate judges an inbound message unnecessary', async () => {
    const run = async (configFilePath: string, f: ReturnType<typeof fakes>) => {
      await expect(
        serveInboundMessageIngest(
          { configFilePath, projectCode: 'example', dryRun: false },
          runner,
          f.factory,
        ),
      ).rejects.toThrow(/consecutive authentication failures/);
      return f.createTask;
    };
    const triage = JSON.stringify({
      judgements: [
        {
          messageId: 'm1',
          category: 'action',
          candidateIssueUrl: 'new',
        },
      ],
    });
    let noGateGmailPulls = 0;
    const noGate = fakes(async (name) => {
      if (!name.endsWith('/gmail')) return [];
      noGateGmailPulls += 1;
      if (noGateGmailPulls === 1) return [notification('h1')];
      throw Object.assign(new Error('invalid_grant: token revoked'), {
        code: 400,
      });
    });
    noGate.triageRun.mockResolvedValue({
      rawText: triage,
      inputTokens: 3,
      outputTokens: 1,
    });
    runner.runCommand.mockReset();
    await run(writeConfig(), noGate);
    expect(noGate.createTask).toHaveBeenCalledTimes(1);

    const tokenListJsonPath = path.join(directory, 'gate-tokens.json');
    fs.writeFileSync(tokenListJsonPath, JSON.stringify([{ token: 'token' }]));
    const skillsDirectoryPath = path.join(directory, 'skills');
    fs.mkdirSync(skillsDirectoryPath);
    fs.mkdirSync(path.join(skillsDirectoryPath, 'sample-skill'));
    fs.writeFileSync(
      path.join(skillsDirectoryPath, 'sample-skill', 'SKILL.md'),
      'description: duties',
    );
    runner.runCommand.mockResolvedValue({
      stdout: JSON.stringify({
        result: JSON.stringify({
          workNeeded: false,
          duty: 'none',
          reason: 'no work',
          category: 'ignore',
        }),
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      stderr: '',
      exitCode: 0,
    });
    let gatedGmailPulls = 0;
    const gated = fakes(async (name) => {
      if (!name.endsWith('/gmail')) return [];
      gatedGmailPulls += 1;
      if (gatedGmailPulls === 1) return [notification('h1')];
      throw Object.assign(new Error('invalid_grant: token revoked'), {
        code: 400,
      });
    });
    gated.triageRun.mockResolvedValue({
      rawText: triage,
      inputTokens: 3,
      outputTokens: 1,
    });
    const originalRateLimitCacheDirectory =
      process.env.TDPM_RATELIMIT_CACHE_DIR;
    const homedirSpy = jest.spyOn(os, 'homedir').mockReturnValue(directory);
    process.env.TDPM_RATELIMIT_CACHE_DIR = directory;
    try {
      await run(
        writeConfig(tokenListJsonPath, undefined, {
          skillsDirectoryPath,
        }),
        gated,
      );
    } finally {
      homedirSpy.mockRestore();
      if (originalRateLimitCacheDirectory === undefined)
        delete process.env.TDPM_RATELIMIT_CACHE_DIR;
      else
        process.env.TDPM_RATELIMIT_CACHE_DIR = originalRateLimitCacheDirectory;
    }
    expect(gated.createTask).not.toHaveBeenCalled();
    expect(gated.triageRun).not.toHaveBeenCalled();
    expect(
      fs.existsSync(path.join(directory, 'work-need-gate-decisions.jsonl')),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(directory, 'work-need-gate-skipped-2026-12-13.jsonl'),
      ),
    ).toBe(true);
    expect(runner.runCommand).toHaveBeenCalledWith(
      'claude',
      expect.arrayContaining([expect.stringContaining('sample-skill: duties')]),
      expect.anything(),
    );
  });

  it.each(['gmail', 'chat'] as const)(
    'does not stop after repeated %s quota failures and waits before retrying that pull',
    async (rateLimitedSource) => {
      let rateLimitFailures = 0;
      let otherSourceAuthFailures = 0;
      const f = fakes(async (name) => {
        await nextTurn();
        const source = name.endsWith('/gmail') ? 'gmail' : 'chat';
        if (source === rateLimitedSource) {
          rateLimitFailures += 1;
          if (rateLimitFailures <= 6)
            throw Object.assign(
              new Error('Quota exceeded: rate limit exceeded'),
              {
                code: 403,
                response: {
                  status: 403,
                  data: {
                    error: {
                      errors: [{ reason: 'rateLimitExceeded' }],
                    },
                  },
                },
              },
            );
          return [];
        }
        if (rateLimitFailures >= 6) {
          otherSourceAuthFailures += 1;
          if (otherSourceAuthFailures <= 5)
            throw Object.assign(new Error('invalid_grant: revoked'), {
              code: 400,
            });
        }
        return [];
      });
      await expect(
        serveInboundMessageIngest(
          {
            configFilePath: writeConfig(),
            projectCode: 'example',
            dryRun: false,
          },
          runner,
          f.factory,
        ),
      ).rejects.toThrow(/consecutive authentication failures/);
      expect(rateLimitFailures).toBeGreaterThan(5);
      expect(
        f.sleepCalls.slice(0, 6).every((milliseconds) => milliseconds >= 60000),
      ).toBe(true);
    },
  );

  it('does not stop after repeated non-authentication pull failures and waits five seconds before retrying that pull', async () => {
    let networkFailures = 0;
    let otherSourceAuthFailures = 0;
    const f = fakes(async (name) => {
      const source = name.endsWith('/gmail') ? 'gmail' : 'chat';
      if (source === 'gmail') {
        networkFailures += 1;
        if (networkFailures <= 6) throw new Error('network down');
        return [];
      }
      if (networkFailures >= 6) {
        otherSourceAuthFailures += 1;
        if (otherSourceAuthFailures <= 5)
          throw Object.assign(new Error('invalid_grant: revoked'), {
            code: 400,
          });
      }
      return [];
    });
    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(networkFailures).toBeGreaterThan(5);
    expect(f.sleepCalls.slice(0, 6)).toEqual([
      5000, 5000, 5000, 5000, 5000, 5000,
    ]);
  });

  it('passes the sent messages of the thread from the Gmail adapter to the sent-record task search', async () => {
    let gmailPulls = 0;
    const sentMessagesInThread = jest.fn(async () => [
      { sentMessageId: '0123456789abcdef', sentAtIso: '2026-12-18T15:46:46Z' },
    ]);
    const searchSentMessages = jest.fn(async () => []);
    const f = fakes(
      async (name) => {
        if (name.endsWith('/gmail')) {
          gmailPulls += 1;
          if (gmailPulls === 1) return [notification('h1')];
          throw Object.assign(new Error('invalid_grant: token revoked'), {
            code: 400,
          });
        }
        return [];
      },
      [],
      () => undefined,
      async () => [],
      async () => [],
      sentMessagesInThread,
      searchSentMessages,
    );
    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(sentMessagesInThread).toHaveBeenCalledWith('t1');
    expect(searchSentMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        taskRepository: 'example/tasks',
        projectUrl: 'https://github.com/orgs/example/projects/1',
      }),
      [
        {
          sentMessageId: '0123456789abcdef',
          sentAtIso: '2026-12-18T15:46:46Z',
        },
      ],
    );
  });

  it('reloads the criteria file between processing batches', async () => {
    const configFilePath = writeConfig();
    const criteriaFilePath = path.join(directory, 'criteria.md');
    fs.writeFileSync(criteriaFilePath, 'criteria v1');
    let gmailPulls = 0;
    let chatPulls = 0;
    let chatBatchReady = false;
    const f = fakes(async (name) => {
      if (name.endsWith('/gmail')) {
        gmailPulls += 1;
        if (gmailPulls === 1) return [notification('h1')];
        if (!chatBatchReady) return [];
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      }
      chatPulls += 1;
      if (chatPulls === 1) return [];
      if (chatPulls === 2) {
        fs.writeFileSync(criteriaFilePath, 'criteria v2');
        chatBatchReady = true;
        return [
          {
            ackId: 'ack-chat-1',
            publishTimeIso: '2026-12-13T00:00:00Z',
            attributes: {
              'ce-type': 'google.workspace.chat.message.v1.created',
            },
            dataBase64: Buffer.from(
              JSON.stringify({
                message: {
                  name: 'spaces/s/messages/m2',
                  sender: { name: 'users/2' },
                  createTime: '2026-12-13T00:03:00Z',
                  text: 'second',
                },
              }),
            ).toString('base64'),
          },
        ];
      }
      throw Object.assign(new Error('invalid_grant: token revoked'), {
        code: 400,
      });
    });

    await expect(
      serveInboundMessageIngest(
        {
          configFilePath,
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);

    const promptContaining = (text: string): unknown =>
      expect.stringContaining(text);
    expect(f.triageRun).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        prompt: promptContaining('criteria v1'),
      }),
    );
    expect(f.triageRun).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: promptContaining('criteria v2'),
      }),
    );
  });

  it('performs one read-only cycle in dry run without acking or writing state', async () => {
    const f = fakes(async (name) =>
      name.endsWith('/gmail') ? [notification('h1')] : [],
    );
    await serveInboundMessageIngest(
      {
        configFilePath: writeConfig(),
        projectCode: 'example',
        dryRun: true,
      },
      runner,
      f.factory,
    );
    expect(f.acked).toEqual([]);
    expect(f.labels).toEqual([]);
    expect(f.state().gmailLastSuccessAtIso).toBeNull();
    expect(f.logs.join('\n')).toContain(
      'dryRun Gmail notification historyId=h1',
    );
  });

  it('runs the work-need gate but does not write its logs during a dry run', async () => {
    const decisionLogPath = path.join(
      directory,
      'work-need-gate-decisions.jsonl',
    );
    const skippedLogPath = path.join(
      directory,
      'work-need-gate-skipped-2026-12-26.jsonl',
    );
    fs.rmSync(decisionLogPath, { force: true });
    fs.rmSync(skippedLogPath, { force: true });
    const tokenListJsonPath = path.join(directory, 'dry-run-gate-tokens.json');
    fs.writeFileSync(tokenListJsonPath, JSON.stringify([{ token: 'token' }]));
    const skillsDirectoryPath = path.join(directory, 'dry-run-gate-skills');
    fs.mkdirSync(path.join(skillsDirectoryPath, 'sample-skill'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(skillsDirectoryPath, 'sample-skill', 'SKILL.md'),
      'description: duties',
    );
    runner.runCommand.mockReset();
    runner.runCommand.mockResolvedValue({
      stdout: JSON.stringify({
        result: JSON.stringify({
          workNeeded: false,
          duty: 'none',
          reason: 'no work',
          category: 'ignore',
        }),
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      stderr: '',
      exitCode: 0,
    });
    const f = fakes(async (name) => {
      if (name.endsWith('/gmail')) return [notification('h1')];
      return [
        {
          ackId: 'ack-chat-1',
          publishTimeIso: '2026-12-26T00:00:00Z',
          attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
          dataBase64: Buffer.from(
            JSON.stringify({
              message: {
                name: 'spaces/s/messages/m2',
                sender: { name: 'users/2' },
                createTime: '2026-12-26T00:03:00Z',
                text: 'work needed gate test',
              },
            }),
          ).toString('base64'),
        },
      ];
    });
    f.triageRun.mockResolvedValue({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: 'm1',
            category: 'action',
            candidateIssueUrl: 'new',
          },
        ],
      }),
      inputTokens: 3,
      outputTokens: 1,
    });
    const originalRateLimitCacheDirectory =
      process.env.TDPM_RATELIMIT_CACHE_DIR;
    const homedirSpy = jest.spyOn(os, 'homedir').mockReturnValue(directory);
    process.env.TDPM_RATELIMIT_CACHE_DIR = directory;
    try {
      await serveInboundMessageIngest(
        {
          configFilePath: writeConfig(tokenListJsonPath, undefined, {
            skillsDirectoryPath,
          }),
          projectCode: 'example',
          dryRun: true,
        },
        runner,
        f.factory,
      );
    } finally {
      homedirSpy.mockRestore();
      if (originalRateLimitCacheDirectory === undefined)
        delete process.env.TDPM_RATELIMIT_CACHE_DIR;
      else
        process.env.TDPM_RATELIMIT_CACHE_DIR = originalRateLimitCacheDirectory;
    }
    expect(runner.runCommand).toHaveBeenCalledWith(
      'claude',
      expect.arrayContaining([expect.stringContaining('sample-skill: duties')]),
      expect.anything(),
    );
    expect(fs.existsSync(decisionLogPath)).toBe(false);
    expect(fs.existsSync(skippedLogPath)).toBe(false);
  });

  it('retries a cap-full pull after one minute instead of waiting for the reservation to expire', async () => {
    let gmailPulls = 0;
    const f = fakes(
      async (name) => {
        if (name.endsWith('/gmail')) {
          gmailPulls += 1;
          if (gmailPulls === 1) return [notification('h1')];
          throw Object.assign(new Error('invalid_grant: token revoked'), {
            code: 400,
          });
        }
        return [];
      },
      Array.from({ length: 5 }, () => '2026-12-13T00:00:00Z'),
    );
    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(f.triageRun).toHaveBeenCalled();
    expect(f.acked).toEqual([expect.objectContaining({ ids: ['ack-h1'] })]);
    expect(f.sleepCalls).toContain(61000);
    expect(f.sleepCalls).not.toContain(541000);
  });

  it('keeps pulling without sleeping for the search rate limit window and without acking or advancing the cursor', async () => {
    let gmailPulls = 0;
    const f = fakes(
      async (name) => {
        if (name.endsWith('/gmail')) {
          gmailPulls += 1;
          if (gmailPulls === 1) return [notification('h1')];
          throw Object.assign(new Error('invalid_grant: token revoked'), {
            code: 400,
          });
        }
        return [];
      },
      [],
      () => undefined,
      async () => {
        throw new InboundSearchRateLimitError(
          'gh search failed with exit code 1: gh: API rate limit exceeded (HTTP 403)',
          null,
        );
      },
    );
    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(f.acked).toEqual([]);
    expect(f.state().gmailHistoryId).toBe('h0');
    expect(f.sleepCalls).not.toContain(61000);
  });

  it('names the Pub/Sub pull as the failing operation in the pull failure line', async () => {
    let gmailPulls = 0;
    const f = fakes(async (name) => {
      if (name.endsWith('/gmail')) {
        gmailPulls += 1;
        if (gmailPulls === 1)
          throw new Error('Requested entity was not found.');
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      }
      return [];
    });
    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(f.logs).toContain(
      'inbound serve Gmail pull failed: Pub/Sub pull failed: Requested entity was not found.',
    );
  });

  it('logs a state read failure on the cap-wait path and keeps the pull loop serving', async () => {
    let gmailPulls = 0;
    let pulledNotification = false;
    let loadsAfterPull = 0;
    const f = fakes(
      async (name) => {
        if (name.endsWith('/gmail')) {
          gmailPulls += 1;
          if (gmailPulls === 1) {
            pulledNotification = true;
            return [notification('h1')];
          }
          throw Object.assign(new Error('invalid_grant: token revoked'), {
            code: 400,
          });
        }
        return [];
      },
      Array.from({ length: 5 }, () => '2026-12-13T00:00:00Z'),
      () => {
        if (!pulledNotification) return;
        loadsAfterPull += 1;
        if (loadsAfterPull >= 2) throw new Error('state unreadable');
      },
    );
    await expect(
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(),
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        f.factory,
      ),
    ).rejects.toThrow(/consecutive authentication failures/);
    expect(f.logs).toContain(
      'inbound serve Gmail pull failed: Serve state read failed: state unreadable',
    );
    expect(gmailPulls).toBeGreaterThan(1);
    expect(f.triageRun).not.toHaveBeenCalled();
  });

  it('uses the token path from --configFilePath when no token config file is given', async () => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    const tokenListJsonPath = path.join(directory, 'config-tokens.json');
    fs.writeFileSync(tokenListJsonPath, '{}');
    const warning = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const f = fakes(async () => []);
    try {
      await serveInboundMessageIngest(
        {
          configFilePath: writeConfig(tokenListJsonPath),
          projectCode: 'example',
          dryRun: true,
        },
        runner,
        async (input) => {
          expect(input.tokenListJsonPath).toBe(tokenListJsonPath);
          return f.factory(input);
        },
      );
      expect(warning).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it('prefers --tokenConfigFilePath over the token path in --configFilePath', async () => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    const configTokenListJsonPath = path.join(directory, 'config-tokens.json');
    const optionTokenListJsonPath = path.join(directory, 'option-tokens.json');
    const tokenConfigFilePath = path.join(directory, 'token-config.yaml');
    fs.writeFileSync(configTokenListJsonPath, '{}');
    fs.writeFileSync(optionTokenListJsonPath, '{}');
    fs.writeFileSync(
      tokenConfigFilePath,
      YAML.stringify({
        claudeCodeOauthTokenListJsonPath: optionTokenListJsonPath,
      }),
    );
    const f = fakes(async () => []);
    await serveInboundMessageIngest(
      {
        configFilePath: writeConfig(configTokenListJsonPath),
        projectCode: 'example',
        dryRun: true,
        tokenConfigFilePath,
      },
      runner,
      async (input) => {
        expect(input.tokenListJsonPath).toBe(optionTokenListJsonPath);
        return f.factory(input);
      },
    );
  });

  it('starts with no token source, warns once, and leaves triage unavailable', async () => {
    const previousTokenPath =
      process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
    const warning = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    let gmailPulls = 0;
    const f = fakes(async (name) => {
      if (name.endsWith('/gmail')) {
        gmailPulls += 1;
        if (gmailPulls === 1) return [notification('h1')];
        throw Object.assign(new Error('invalid_grant: token revoked'), {
          code: 400,
        });
      }
      return [];
    });
    try {
      await expect(
        serveInboundMessageIngest(
          {
            configFilePath: writeConfig(),
            projectCode: 'example',
            dryRun: false,
          },
          runner,
          f.factory,
        ),
      ).rejects.toThrow(/consecutive authentication failures/);
      expect(f.acked).toEqual([]);
      expect(f.triageRun).not.toHaveBeenCalled();
      expect(warning).toHaveBeenCalledWith(
        'inbound triage OAuth token source is not configured: provide --tokenConfigFilePath, claudeCodeOauthTokenListJsonPath in --configFilePath, or CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH; triage will fail until it is configured.\n',
      );
      expect(warning).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
      if (previousTokenPath === undefined)
        delete process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
      else
        process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH = previousTokenPath;
    }
  });

  describe('daemon read token source', () => {
    const appPrivateKeyPaths = [
      '/keys/app-a-private-key.pem',
      '/keys/app-b-private-key.pem',
    ];
    const stoppedBeforeGithubRead = 'stopped before any GitHub read';
    let mintSpy: jest.SpyInstance;
    let issueStatusSpy: jest.SpyInstance<
      ReturnType<typeof inboundOperations.issueStatusRepositoryOf>,
      Parameters<typeof inboundOperations.issueStatusRepositoryOf>
    >;
    let nextActionSpy: jest.SpyInstance<
      ReturnType<typeof inboundOperations.nextActionRepositoryOf>,
      Parameters<typeof inboundOperations.nextActionRepositoryOf>
    >;
    let pullSpy: jest.SpyInstance;

    beforeEach(() => {
      mintSpy = jest
        .spyOn(githubAppTokenMinter, 'mintReadOnlyTokensFromKeyPaths')
        .mockResolvedValue([]);
      issueStatusSpy = jest.spyOn(inboundOperations, 'issueStatusRepositoryOf');
      nextActionSpy = jest.spyOn(inboundOperations, 'nextActionRepositoryOf');
      pullSpy = jest
        .spyOn(GooglePubSubInboundPushSubscription.prototype, 'pull')
        .mockRejectedValue(new Error(stoppedBeforeGithubRead));
    });

    afterEach(() => {
      mintSpy.mockRestore();
      issueStatusSpy.mockRestore();
      nextActionSpy.mockRestore();
      pullSpy.mockRestore();
    });

    const runDryCycle = (githubAppPrivateKeyPaths?: string[]) =>
      serveInboundMessageIngest(
        {
          configFilePath: writeConfig(undefined, githubAppPrivateKeyPaths),
          projectCode: 'example',
          dryRun: true,
        },
        runner,
      );

    it('hands the issue status and next action repositories a read token source that yields the App tokens in quota order', async () => {
      mintSpy.mockResolvedValue(['app-most-core-quota', 'app-less-core-quota']);

      await expect(runDryCycle(appPrivateKeyPaths)).rejects.toThrow(
        stoppedBeforeGithubRead,
      );

      expect(issueStatusSpy).toHaveBeenCalledTimes(1);
      expect(nextActionSpy).toHaveBeenCalledTimes(1);
      for (const spy of [issueStatusSpy, nextActionSpy]) {
        const readTokenSource = spy.mock.calls[0]?.[1];
        expect(await readTokenSource?.()).toEqual([
          'app-most-core-quota',
          'app-less-core-quota',
        ]);
      }
      expect(mintSpy).toHaveBeenCalledWith(appPrivateKeyPaths);
    });

    it('gives the issue status and next action repositories no read token and mints nothing when no App key path is configured', async () => {
      await expect(runDryCycle()).rejects.toThrow(stoppedBeforeGithubRead);

      expect(issueStatusSpy).toHaveBeenCalledTimes(1);
      expect(nextActionSpy).toHaveBeenCalledTimes(1);
      for (const spy of [issueStatusSpy, nextActionSpy]) {
        const readTokenSource = spy.mock.calls[0]?.[1];
        expect(
          readTokenSource === undefined ? [] : await readTokenSource(),
        ).toEqual([]);
      }
      expect(mintSpy).not.toHaveBeenCalled();
    });
  });
});
