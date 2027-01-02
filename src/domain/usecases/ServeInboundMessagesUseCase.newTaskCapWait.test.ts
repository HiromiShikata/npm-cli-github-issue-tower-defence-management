import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { CandidateTask } from '../entities/inboundMessage/InboundMessage';
import { NodeFileInboundStageTimingWriter } from '../../adapter/repositories/NodeFileInboundStageTimingWriter';
import {
  serveInboundMessageIngest,
  type ServeInboundMessageAdapterFactory,
} from '../../adapter/entry-points/cli/serveInboundMessageIngest';
import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import { parseInboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';

type HarnessOptions = {
  messageIds?: string[];
  deliveries?: InboundPushDelivery[];
  initialState?: Partial<InboundServeState>;
  expectedCreateTaskCount?: number;
  failingCreateTaskCall?: number;
  blockScan?: boolean;
  historyMessageIds?: string[][];
  waitForSharedTaskBeforeSecondPull?: boolean;
  conversationTaskAppearsOnSearchCall?: number;
  expectedCommentCount?: number;
};

type Harness = {
  directory: string;
  configFilePath: string;
  factory: ServeInboundMessageAdapterFactory;
  triageRun: jest.Mock;
  searchOpenTasksRecordingConversation: jest.Mock;
  searchOpenTasksRecordingSender: jest.Mock;
  createTask: jest.Mock;
  commentOnTask: jest.Mock;
  stageLines: string[];
  state: () => InboundServeState;
  releaseScan: () => void;
  stopPulling: () => void;
  setNow: (nowIso: string) => void;
  pullCount: () => number;
  stallIssueCreate: jest.Mock;
};

const isServeState = (value: unknown): value is InboundServeState =>
  typeof value === 'object' && value !== null && 'gmailHistoryId' in value;

const readState = (statePath: string): InboundServeState => {
  const state: unknown = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  if (!isServeState(state)) throw new Error('invalid serve state');
  return state;
};

const readProcessedKeys = (processedPath: string): string[] => {
  const keys: unknown = JSON.parse(fs.readFileSync(processedPath, 'utf8'));
  if (!Array.isArray(keys)) throw new Error('invalid processed state');
  return keys.map(String);
};

const isIngestConfigDocument = (
  value: unknown,
): value is { inboundMessageIngest: { serve: unknown } } =>
  typeof value === 'object' &&
  value !== null &&
  'inboundMessageIngest' in value;

const runner = { runCommand: jest.fn(), spawnInteractive: jest.fn() };
const nextTurn = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

const testRunTimeoutMilliseconds = 15 * 60 * 1000;

const boundedRun = async (run: Promise<void>): Promise<void> => {
  let timeoutId: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      run,
      new Promise<void>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error('test run exceeded its time bound')),
          testRunTimeoutMilliseconds,
        );
      }),
    ]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
};

const delivery = (historyId: string): InboundPushDelivery => ({
  ackId: `ack-${historyId}`,
  publishTimeIso: '2027-01-01T00:00:00Z',
  attributes: {},
  dataBase64: Buffer.from(
    JSON.stringify({ emailAddress: 'inbox@example.test', historyId }),
  ).toString('base64'),
});

const createHarness = (
  directory: string,
  options: HarnessOptions = {},
): Harness => {
  const messageIds = options.messageIds ?? ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'];
  const deliveries = options.deliveries ?? [delivery('h1')];
  const criteriaPath = path.join(directory, 'criteria.md');
  const oauthPath = path.join(directory, 'oauth.json');
  const statePath = path.join(directory, 'serve.json');
  const processedPath = path.join(directory, 'processed.json');
  fs.writeFileSync(criteriaPath, 'criteria');
  fs.writeFileSync(
    oauthPath,
    JSON.stringify({
      client_id: 'client',
      client_secret: 'secret',
      refresh_token: 'refresh',
    }),
  );
  fs.writeFileSync(path.join(directory, 'tokens.json'), '[]');
  if (!fs.existsSync(statePath)) {
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        serviceStartedAtIso: '2027-01-01T00:00:00Z',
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
        ...options.initialState,
      }),
    );
  } else if (options.initialState !== undefined) {
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        ...readState(statePath),
        ...options.initialState,
      }),
    );
  }
  if (!fs.existsSync(processedPath)) fs.writeFileSync(processedPath, '[]');
  const configFilePath = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    configFilePath,
    YAML.stringify({
      claudeCodeOauthTokenListJsonPath: path.join(directory, 'tokens.json'),
      manager: 'manager',
      inboundMessageIngest: {
        stateFilePath: statePath,
        stateDirectoryPath: directory,
        triage: { model: 'model' },
        opusCheck: { model: 'model', rulesFilePath: criteriaPath },
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/orgs/example/projects/1',
            taskRepository: 'example/tasks',
            criteriaFilePath: criteriaPath,
            skipLabelIds: [],
            newTaskLabelNames: [],
            maxNewTasksPer10Minutes: 5,
          },
        ],
        ownerSenderIds: ['users/example'],
        serve: {
          stateFilePath: statePath,
          sweepIntervalMinutes: 15,
          stallThresholdMinutes: 15,
          renewalMarginMinutes: 60,
          gmail: {
            mailboxAddress: 'inbox@example.test',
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
            mailboxUserName: 'users/example',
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
  let nowIso = '2027-01-01T00:00:00Z';
  let currentMessageIds = messageIds;
  let historyCalls = 0;
  let pulls = 0;
  let turns = 0;
  let pullingStopped = false;
  let scanReleased = false;
  let releaseScan!: () => void;
  const scanBlocked = new Promise<void>((resolve) => {
    releaseScan = () => {
      scanReleased = true;
      resolve();
    };
  });
  const state = (): InboundServeState => readState(statePath);
  const triageRun = jest.fn().mockImplementation(async () => ({
    rawText: JSON.stringify({
      judgements: currentMessageIds.map((messageId) => ({
        messageId,
        category: 'action',
        candidateIssueUrl: 'new',
      })),
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  let sharedTask: CandidateTask | null = null;
  const searchOpenTasksRecordingConversation = jest
    .fn()
    .mockImplementation(async (_project: unknown, conversationId: string) => {
      if (
        conversationId === 'thread-shared' &&
        options.conversationTaskAppearsOnSearchCall !== undefined &&
        searchOpenTasksRecordingConversation.mock.calls.length >=
          options.conversationTaskAppearsOnSearchCall &&
        sharedTask === null
      ) {
        sharedTask = {
          issueUrl: 'https://github.com/example/tasks/issues/7',
          title: 'Existing thread task',
          body: 'Existing thread task body',
        };
      }
      return conversationId === 'thread-shared' && sharedTask !== null
        ? [sharedTask]
        : [];
    });
  const createTask = jest.fn(
    async (input: { title: string; body: string }): Promise<CandidateTask> => {
      const task = {
        issueUrl: `https://github.com/example/tasks/issues/${createTask.mock.calls.length + 1}`,
        title: input.title,
        body: input.body,
      };
      if (createTask.mock.calls.length === options.failingCreateTaskCall)
        throw new Error('create failed');
      if (input.title.includes('m6')) sharedTask = task;
      return task;
    },
  );
  const searchOpenTasksRecordingSender = jest.fn().mockResolvedValue([]);
  const commentOnTask = jest.fn().mockResolvedValue(undefined);
  const stallIssueCreate = jest
    .fn()
    .mockResolvedValue('https://github.com/example/tasks/issues/1');
  const stageLines: string[] = [];
  const stageTimingWriter = new NodeFileInboundStageTimingWriter(
    path.join(directory, 'stage-timing.jsonl'),
  );
  jest.spyOn(stageTimingWriter, 'write').mockImplementation((line) => {
    stageLines.push(line);
  });
  const factory: ServeInboundMessageAdapterFactory = async () => ({
    pushSubscription: {
      pull: async (name) => {
        await nextTurn();
        if (pullingStopped)
          throw Object.assign(new Error('invalid_grant'), { code: 400 });
        if (!name.endsWith('/gmail')) return [];
        pulls += 1;
        if (pulls === 2 && options.waitForSharedTaskBeforeSecondPull === true) {
          while (sharedTask === null) await nextTurn();
        }
        if (pulls <= deliveries.length) return [deliveries[pulls - 1]];
        turns += 1;
        const hasExpectation =
          options.expectedCreateTaskCount !== undefined ||
          options.expectedCommentCount !== undefined;
        const expectationsMet =
          createTask.mock.calls.length >=
            (options.expectedCreateTaskCount ?? 0) &&
          commentOnTask.mock.calls.length >=
            (options.expectedCommentCount ?? 0);
        if ((hasExpectation && expectationsMet) || turns >= 1000)
          throw Object.assign(new Error('invalid_grant'), { code: 400 });
        return [];
      },
      acknowledge: async () => undefined,
    },
    gmailApi: {
      listHistoryMessageIds: async () => {
        currentMessageIds =
          options.historyMessageIds === undefined
            ? messageIds
            : (options.historyMessageIds[historyCalls++] ?? []);
        return { kind: 'ok', historyId: 'h1', messageIds: currentMessageIds };
      },
      listMessageIdsSince: async () => {
        if (options.blockScan && !scanReleased) await scanBlocked;
        return [];
      },
      findThreadIdByRfcMessageId: async () => null,
      currentHistoryId: async () => 'h1',
      getMessage: async (messageId) => ({
        id: messageId,
        threadId:
          messageId === 'm6' || messageId === 'm7'
            ? 'thread-shared'
            : `thread-${messageId}`,
        internalDate: '1798761600000',
        labelIds: [],
        payload: {
          headers: [
            { name: 'From', value: 'Sender <sender@example.test>' },
            { name: 'Subject', value: `Subject ${messageId}` },
          ],
          mimeType: 'text/plain',
          body: {
            data: Buffer.from(`Body ${messageId}`).toString('base64url'),
          },
        },
      }),
      ensureLabelIds: async (names) =>
        Object.fromEntries(names.map((name) => [name, `label-${name}`])),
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
      load: state,
      update: (change) => {
        const next = { ...state(), ...change(state()) };
        fs.writeFileSync(statePath, JSON.stringify(next));
        return next;
      },
    },
    stallIssueRepository: {
      findOpenStallIssueUrl: async () => null,
      createStallIssue: stallIssueCreate,
    },
    taskRepository: {
      searchOpenTasksMentioning: async () => [],
      searchOpenTasksRecordingConversation,
      searchOpenTasksRecordingSender,
      searchOpenTasksMentioningSentMessages: async () => [],
      searchOpenTasksRecordingCounterpartyKeys: async () => [],
      findTaskByExactTitleUpdatedSince: async () => null,
      commentOnTask,
      createTask,
    },
    processedStateRepository: {
      isProcessed: async (key) =>
        readProcessedKeys(processedPath).includes(key),
      markProcessed: async (keys) => {
        const current = readProcessedKeys(processedPath);
        fs.writeFileSync(
          processedPath,
          JSON.stringify([...new Set([...current, ...keys])]),
        );
      },
    },
    triageRepository: { runTriage: triageRun },
    clock: { nowIso: () => nowIso },
    logWriter: { write: () => undefined },
    stageTimingWriter,
    recordIngestResult: async () => undefined,
    pendingIngestRecordRepository: {
      load: async () => [],
      save: async () => undefined,
    },
    sleep: async (milliseconds) => {
      await nextTurn();
      nowIso = new Date(Date.parse(nowIso) + milliseconds).toISOString();
    },
  });
  return {
    directory,
    configFilePath,
    factory,
    triageRun,
    searchOpenTasksRecordingConversation,
    searchOpenTasksRecordingSender,
    createTask,
    commentOnTask,
    stageLines,
    state,
    releaseScan,
    stopPulling: () => {
      pullingStopped = true;
    },
    setNow: (value) => {
      nowIso = value;
    },
    pullCount: () => pulls,
    stallIssueCreate,
  };
};

describe('serveInboundMessageIngest new-task cap wait', () => {
  it('judges and searches waiting messages once and creates each task after a slot frees', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-cap-test-'),
    );
    const harness = createHarness(directory, { expectedCreateTaskCount: 6 });
    let run: Promise<void> | undefined;
    try {
      run = serveInboundMessageIngest(
        {
          configFilePath: harness.configFilePath,
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        harness.factory,
      );
      await expect(boundedRun(run)).rejects.toThrow();
      expect(harness.triageRun).toHaveBeenCalledTimes(2);
      expect(harness.searchOpenTasksRecordingSender).toHaveBeenCalledTimes(6);
      expect(harness.createTask).toHaveBeenCalledTimes(6);
      expect(
        harness.stageLines.some(
          (line) =>
            line.includes('newTaskCapWaitStartedAtIso') &&
            line.includes('newTaskCapWaitEndedAtIso'),
        ),
      ).toBe(true);
      expect(harness.stallIssueCreate).toHaveBeenCalled();
    } finally {
      harness.releaseScan();
      harness.stopPulling();
      await run?.catch(() => undefined);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps creating tasks for continuously arriving messages beyond one cap window', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-cap-test-'),
    );
    const messageIds = Array.from(
      { length: 15 },
      (_, index) => `m${index + 1}`,
    );
    const harness = createHarness(directory, {
      messageIds,
      deliveries: [delivery('h1'), delivery('h2'), delivery('h3')],
      historyMessageIds: [
        messageIds.slice(0, 5),
        messageIds.slice(5, 10),
        messageIds.slice(10),
      ],
      expectedCreateTaskCount: messageIds.length - 1,
      expectedCommentCount: 1,
    });
    let run: Promise<void> | undefined;
    try {
      run = serveInboundMessageIngest(
        {
          configFilePath: harness.configFilePath,
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        harness.factory,
      );
      await expect(boundedRun(run)).rejects.toThrow();
      expect(harness.createTask).toHaveBeenCalledTimes(messageIds.length - 1);
      expect(harness.commentOnTask).toHaveBeenCalledTimes(1);
      expect(harness.triageRun.mock.calls.length).toBeGreaterThan(2);
    } finally {
      harness.releaseScan();
      harness.stopPulling();
      await run?.catch(() => undefined);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('records a cap-waiting message on a task that appears in its conversation', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-cap-test-'),
    );
    const harness = createHarness(directory, {
      messageIds: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'],
      conversationTaskAppearsOnSearchCall: 7,
      expectedCreateTaskCount: 5,
      expectedCommentCount: 1,
    });
    let run: Promise<void> | undefined;
    try {
      run = serveInboundMessageIngest(
        {
          configFilePath: harness.configFilePath,
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        harness.factory,
      );
      await expect(boundedRun(run)).rejects.toThrow();
      expect(harness.createTask).toHaveBeenCalledTimes(5);
      expect(harness.commentOnTask).toHaveBeenCalledWith(
        'https://github.com/example/tasks/issues/7',
        expect.anything(),
      );
      expect(harness.searchOpenTasksRecordingConversation).toHaveBeenCalled();
    } finally {
      harness.releaseScan();
      harness.stopPulling();
      await run?.catch(() => undefined);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('creates one task for two cap-waiting messages in the same conversation', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-cap-test-'),
    );
    const harness = createHarness(directory, {
      messageIds: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'],
      expectedCreateTaskCount: 6,
    });
    let run: Promise<void> | undefined;
    try {
      run = serveInboundMessageIngest(
        {
          configFilePath: harness.configFilePath,
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        harness.factory,
      );
      await expect(boundedRun(run)).rejects.toThrow();
      expect(harness.createTask).toHaveBeenCalledTimes(6);
      expect(harness.commentOnTask).toHaveBeenCalledTimes(1);
      expect(harness.commentOnTask).toHaveBeenCalledWith(
        'https://github.com/example/tasks/issues/7',
        expect.anything(),
      );
    } finally {
      harness.releaseScan();
      harness.stopPulling();
      await run?.catch(() => undefined);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('finishes persisted waiting messages after restart without another judgement', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-cap-test-'),
    );
    const first = createHarness(directory, { expectedCreateTaskCount: 6 });
    let firstRun: Promise<void> | undefined;
    let secondRun: Promise<void> | undefined;
    try {
      firstRun = serveInboundMessageIngest(
        {
          configFilePath: first.configFilePath,
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        async (input) => {
          const adapters = await first.factory(input);
          let pullCount = 0;
          const pull = adapters.pushSubscription.pull.bind(
            adapters.pushSubscription,
          );
          adapters.pushSubscription.pull = async (name, maxMessages) => {
            pullCount += 1;
            if (pullCount > 1)
              throw Object.assign(new Error('invalid_grant'), { code: 400 });
            return pull(name, maxMessages);
          };
          return adapters;
        },
      );
      await expect(boundedRun(firstRun)).rejects.toThrow(
        /consecutive authentication failures/,
      );
      expect(first.state().newTaskCapWaiting).toEqual(expect.any(Array));
      const second = createHarness(directory, {
        messageIds: [],
        expectedCreateTaskCount: 1,
        initialState: { recentNewTaskCreatedAtIso: [] },
      });
      try {
        secondRun = serveInboundMessageIngest(
          {
            configFilePath: second.configFilePath,
            projectCode: 'example',
            dryRun: false,
          },
          runner,
          second.factory,
        );
        await expect(boundedRun(secondRun)).rejects.toThrow();
        expect(second.triageRun).toHaveBeenCalledTimes(0);
        expect(second.createTask).toHaveBeenCalledTimes(1);
      } finally {
        second.releaseScan();
        second.stopPulling();
        await secondRun?.catch(() => undefined);
        fs.rmSync(directory, { recursive: true, force: true });
      }
    } catch (error) {
      first.releaseScan();
      first.stopPulling();
      await firstRun?.catch(() => undefined);
      await secondRun?.catch(() => undefined);
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  });

  it('keeps waiting messages after a cycle exception without creating duplicates', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-cap-test-'),
    );
    const first = createHarness(directory, { expectedCreateTaskCount: 6 });
    let firstRun: Promise<void> | undefined;
    let secondRun: Promise<void> | undefined;
    try {
      firstRun = serveInboundMessageIngest(
        {
          configFilePath: first.configFilePath,
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        async (input) => {
          const adapters = await first.factory(input);
          let pullCount = 0;
          const pull = adapters.pushSubscription.pull.bind(
            adapters.pushSubscription,
          );
          adapters.pushSubscription.pull = async (name, maxMessages) => {
            pullCount += 1;
            if (pullCount > 1)
              throw Object.assign(new Error('invalid_grant'), { code: 400 });
            return pull(name, maxMessages);
          };
          return adapters;
        },
      );
      await expect(boundedRun(firstRun)).rejects.toThrow(
        /consecutive authentication failures/,
      );
      const waiting = first.state().newTaskCapWaiting;
      expect(waiting).toEqual(expect.any(Array));
      const second = createHarness(directory, {
        messageIds: ['m7'],
        initialState: {
          newTaskCapWaiting: waiting,
          recentNewTaskCreatedAtIso: Array.from(
            { length: 5 },
            () => '2027-01-02T00:00:00Z',
          ),
        },
      });
      secondRun = serveInboundMessageIngest(
        {
          configFilePath: second.configFilePath,
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        async (input) => {
          const adapters = await second.factory(input);
          adapters.gmailApi.listHistoryMessageIds = jest
            .fn()
            .mockRejectedValue(new Error('cycle failed'));
          return adapters;
        },
      );
      await expect(boundedRun(secondRun)).rejects.toThrow();
      expect(second.state().newTaskCapWaiting).toEqual(waiting);
      expect(second.createTask).not.toHaveBeenCalled();
    } finally {
      first.releaseScan();
      first.stopPulling();
      await firstRun?.catch(() => undefined);
      await secondRun?.catch(() => undefined);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('retries the creation of a waiting message after it fails', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-cap-test-'),
    );
    const harness = createHarness(directory, {
      expectedCreateTaskCount: 7,
      failingCreateTaskCall: 6,
    });
    let run: Promise<void> | undefined;
    try {
      run = serveInboundMessageIngest(
        {
          configFilePath: harness.configFilePath,
          projectCode: 'example',
          dryRun: false,
        },
        runner,
        harness.factory,
      );
      await expect(boundedRun(run)).rejects.toThrow();
      expect(harness.createTask).toHaveBeenCalledTimes(7);
      expect(harness.state().newTaskCapWaiting).toEqual([]);
    } finally {
      harness.releaseScan();
      harness.stopPulling();
      await run?.catch(() => undefined);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('lets a delivery finish while a full Gmail scan is blocked', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-cap-test-'),
    );
    const harness = createHarness(directory, {
      messageIds: ['m1'],
      expectedCreateTaskCount: 1,
      blockScan: true,
    });
    let resolveScanStarted!: () => void;
    const scanStarted = new Promise<void>((resolve) => {
      resolveScanStarted = resolve;
    });
    const acknowledged: string[][] = [];
    let sweep: Promise<void> | undefined;
    let deliveryRun: Promise<void> | undefined;
    try {
      const document: unknown = YAML.parse(
        fs.readFileSync(harness.configFilePath, 'utf8'),
      );
      if (!isIngestConfigDocument(document)) throw new Error('invalid config');
      const adapters = await harness.factory({
        config: parseInboundServeConfig(document.inboundMessageIngest.serve),
        configFilePath: harness.configFilePath,
        processedStateFilePath: path.join(directory, 'processed.json'),
        projectCode: 'example',
        runner,
        tokenListJsonPath: path.join(directory, 'tokens.json'),
      });
      let historyCallCount = 0;
      adapters.gmailApi.listHistoryMessageIds = async () => {
        historyCallCount += 1;
        if (historyCallCount === 1) return { kind: 'historyExpired' };
        return { kind: 'ok', historyId: 'h1', messageIds: ['m1'] };
      };
      const listMessageIdsSince = adapters.gmailApi.listMessageIdsSince.bind(
        adapters.gmailApi,
      );
      adapters.gmailApi.listMessageIdsSince = async (iso) => {
        resolveScanStarted();
        return listMessageIdsSince(iso);
      };
      const acknowledge = adapters.pushSubscription.acknowledge.bind(
        adapters.pushSubscription,
      );
      adapters.pushSubscription.acknowledge = async (name, ackIds) => {
        acknowledged.push(ackIds);
        return acknowledge(name, ackIds);
      };
      const useCase = new ServeInboundMessagesUseCase({
        processMessages: {
          isProcessed: async () => false,
          execute: async ({ messages }) => {
            await harness.triageRun();
            return {
              outcomes: messages.map((message) => ({
                messageKey: `${message.channel}:${message.messageId}`,
                outcome: 'ignored' as const,
              })),
              triageUsages: [],
            };
          },
        },
        project: {
          projectCode: 'example',
          projectUrl: 'https://github.com/orgs/example/projects/1',
          taskRepository: 'example/tasks',
          criteriaFilePath: path.join(directory, 'criteria.md'),
          skipLabelIds: [],
          newTaskLabelNames: [],
          newTaskLabelRules: [],
        },
        triageModel: 'model',
        loadCriteriaText: () => 'criteria',
        config: parseInboundServeConfig(document.inboundMessageIngest.serve),
        ...adapters,
        dryRun: false,
      });
      sweep = useCase.sweepGmail();
      let scanObserved = false;
      for (let turn = 0; turn < 300; turn += 1) {
        scanObserved = await Promise.race([
          scanStarted.then(() => true),
          nextTurn().then(() => false),
        ]);
        if (scanObserved) break;
      }
      expect(scanObserved).toBe(true);
      deliveryRun = useCase.handleGmailDeliveries([delivery('h1')]);
      for (
        let turn = 0;
        turn < 300 && harness.triageRun.mock.calls.length === 0;
        turn += 1
      )
        await nextTurn();
      expect(harness.triageRun).toHaveBeenCalledTimes(1);
      expect(acknowledged.flat()).toEqual(['ack-h1']);
      harness.releaseScan();
      await boundedRun(Promise.all([sweep, deliveryRun]).then(() => undefined));
    } finally {
      harness.releaseScan();
      harness.stopPulling();
      await sweep?.catch(() => undefined);
      await deliveryRun?.catch(() => undefined);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
