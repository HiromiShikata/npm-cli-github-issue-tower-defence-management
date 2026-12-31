import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import type { GmailMessageResource } from '../services/inboundMessage/inboundGmailMessage';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundPushDelivery } from './adapter-interfaces/InboundPushSubscription';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import { ServeInboundMessagesUseCase } from './ServeInboundMessagesUseCase';
import {
  ProcessInboundMessagesUseCase,
  type InboundMessageOutcome,
} from './ProcessInboundMessagesUseCase';
import { chatMessageEventToInboundMessage } from '../services/inboundMessage/inboundChatEvent';
import { inboundThreadKeyOf } from '../services/inboundMessage/inboundThreadKey';

const config = {
  stateFilePath: '/tmp/state.json',
  sweepIntervalMinutes: 15,
  stallThresholdMinutes: 15,
  renewalMarginMinutes: 60,
  gmail: {
    mailboxAddress: 'user@example.com',
    topicName: 'projects/example/topics/gmail',
    subscriptionName: 'projects/example/subscriptions/gmail',
    serviceAccountKeyFilePath: '/tmp/key',
    userOAuthCredentialsFilePath: '/tmp/oauth',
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
    userOAuthCredentialsFilePath: '/tmp/oauth',
  },
} satisfies InboundServeConfig;

type PendingRecord = {
  outcomes: InboundMessageOutcome[];
  messages: InboundMessage[];
  nowIso: string;
};

const chatCreatedType = 'google.workspace.chat.message.v1.created';

const delivery = (data: unknown): InboundPushDelivery => ({
  ackId: 'ack-1',
  publishTimeIso: '2026-12-13T00:00:00Z',
  attributes: { 'ce-type': chatCreatedType },
  dataBase64: Buffer.from(JSON.stringify(data)).toString('base64'),
});

const ownerPost = {
  message: {
    name: 'spaces/s/messages/owner1',
    thread: { name: 'spaces/s/threads/t1' },
    sender: { name: 'users/1' },
    createTime: '2026-12-13T00:00:00Z',
    text: 'answer from the owner',
    space: { name: 'spaces/s', spaceType: 'SPACE' },
  },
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
  writes = 0;
  load() {
    return this.state;
  }
  update(change: (current: typeof this.state) => Partial<typeof this.state>) {
    this.state = { ...this.state, ...change(this.state) };
    this.writes += 1;
    return this.state;
  }
}

const realProcessMessages = (args: {
  ownerSenderIds: readonly string[];
  answers: InboundThreadAnswer[];
  runTriage: jest.Mock;
  createTask: jest.Mock;
}) => {
  const processed = new Set<string>();
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: jest.fn(async () => undefined),
    createTask: args.createTask,
  };
  const triageRepository: InboundTriageRepository = {
    runTriage: args.runTriage,
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => processed.has(key),
    markProcessed: async (keys) => {
      keys.forEach((key) => processed.add(key));
    },
  };
  const threadAnswerRepository: InboundThreadAnswerRepository = {
    readAnswers: async () => args.answers,
    recordAnswer: jest.fn(async (answer: InboundThreadAnswer) => {
      args.answers.push(answer);
    }),
  };
  return {
    isProcessed: jest.fn().mockResolvedValue(false),
    execute: async (
      input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
    ) =>
      new ProcessInboundMessagesUseCase({
        triageRepository,
        taskRepository,
        processedStateRepository,
        threadIdOfRfcMessageId: jest.fn(async () => null),
        threadAnswerRepository,
      }).execute({ ...input, ownerSenderIds: args.ownerSenderIds }),
  };
};

const noOwnerSenderIds: readonly string[] = [];

const dependencies = (overrides: Record<string, unknown> = {}) => {
  const state = new FakeState();
  const acked: string[] = [];
  const logs: string[] = [];
  const recordIngestResult = jest.fn().mockResolvedValue(undefined);
  const pendingRecords: PendingRecord[] = [];
  const pendingIngestRecordRepository = {
    load: jest.fn(async (): Promise<PendingRecord[]> => pendingRecords),
    save: jest.fn(async (records: PendingRecord[]) => {
      pendingRecords.splice(0, pendingRecords.length, ...records);
    }),
  };
  const deps = {
    processMessages: {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: jest.fn(),
    },
    project: {
      projectCode: 'example',
      taskRepository: 'example/tasks',
      projectUrl: 'https://github.com/users/example/projects/7',
      criteriaFilePath: '/tmp/criteria',
      skipLabelIds: [],
      newTaskLabelNames: [],
      newTaskLabelRules: [],
      maxNewTasksPer10Minutes: 5,
    },
    triageModel: 'model',
    loadCriteriaText: () => 'criteria',
    config,
    pushSubscription: {
      pull: jest.fn(),
      acknowledge: jest.fn(async (_name: string, ids: string[]) => {
        if (ids.length === 0 || ids.some((id) => id === ''))
          throw new Error('ackIds must be non-empty');
        acked.push(...ids);
      }),
    },
    gmailApi: {
      listHistoryMessageIds: jest
        .fn()
        .mockResolvedValue({ kind: 'ok', historyId: 'h1', messageIds: [] }),
      listMessageIdsSince: jest.fn().mockResolvedValue([]),
      findThreadIdByRfcMessageId: jest.fn(async () => null),
      currentHistoryId: jest.fn().mockResolvedValue('h1'),
      getMessage: jest.fn().mockResolvedValue({}),
      ensureLabelIds: jest.fn().mockResolvedValue({}),
      addLabel: jest.fn(async () => undefined),
      renewWatch: jest
        .fn()
        .mockResolvedValue({ expiresAtIso: '2026-12-14T00:00:00Z' }),
    },
    chatSubscriptionApi: {
      ensureSubscription: jest.fn().mockResolvedValue({
        name: 'subscriptions/chat',
        expireTimeIso: '2026-12-14T00:00:00Z',
      }),
    },
    stateRepository: state,
    stallIssueRepository: {
      findOpenStallIssueUrl: jest.fn().mockResolvedValue(null),
      createStallIssue: jest
        .fn()
        .mockResolvedValue('https://github.com/example/tasks/issues/2'),
    },
    logWriter: { write: jest.fn((line: string) => logs.push(line)) },
    clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T00:01:00Z') },
    recordIngestResult,
    pendingIngestRecordRepository,
    dryRun: false,
    ownerSenderIds: noOwnerSenderIds,
    ...overrides,
  };
  return { deps, state, acked, logs };
};

const expectedOwnerMessage = (): InboundMessage => {
  const message = chatMessageEventToInboundMessage(
    { ceType: chatCreatedType, data: ownerPost },
    config.chat.mailboxUserName,
  );
  if (message === null) throw new Error('owner post did not parse');
  return message;
};

describe('ServeInboundMessagesUseCase owner answer recording', () => {
  it.each([
    {
      name: 'records the mailbox-sent post as the thread answer when owner sender ids are configured',
      ownerSenderIds: ['users/1'],
      recorded: true,
    },
    {
      name: 'records nothing for the mailbox-sent post when no owner sender ids are configured',
      ownerSenderIds: [],
      recorded: false,
    },
  ])('$name', async ({ ownerSenderIds, recorded }) => {
    const answers: InboundThreadAnswer[] = [];
    const runTriage = jest.fn();
    const createTask = jest.fn();
    const processMessages = realProcessMessages({
      ownerSenderIds,
      answers,
      runTriage,
      createTask,
    });
    const { deps } = dependencies({ processMessages, ownerSenderIds });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleChatDeliveries([delivery(ownerPost)]);

    const sent = expectedOwnerMessage();
    expect(answers).toEqual(
      recorded
        ? [
            {
              threadKey: inboundThreadKeyOf(sent),
              answeredAtIso: sent.sentAtIso,
            },
          ]
        : [],
    );
    expect(runTriage).not.toHaveBeenCalled();
    expect(createTask).not.toHaveBeenCalled();
  });
});

describe('ServeInboundMessagesUseCase owner answer from Gmail', () => {
  it('records a Gmail owner-sent message as the thread answer, makes no Gmail label call, and does not triage it', async () => {
    const ownerSenderIds = ['user@example.com'];
    const ownerGmail: GmailMessageResource = {
      id: 'm1',
      threadId: 't1',
      internalDate: String(Date.UTC(2026, 11, 13)),
      labelIds: ['SENT'],
      payload: {
        headers: [
          { name: 'From', value: 'user@example.com' },
          { name: 'Subject', value: 'reply' },
        ],
        mimeType: 'text/plain',
        body: { data: Buffer.from('answer').toString('base64url') },
      },
    };
    const answers: InboundThreadAnswer[] = [];
    const runTriage = jest.fn();
    const createTask = jest.fn();
    const processMessages = realProcessMessages({
      ownerSenderIds,
      answers,
      runTriage,
      createTask,
    });
    const ensureLabelIds = jest.fn().mockResolvedValue({});
    const addLabel = jest.fn(async () => undefined);
    const { deps } = dependencies({
      processMessages,
      ownerSenderIds,
      gmailApi: {
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'h1',
          messageIds: ['m1'],
        }),
        listMessageIdsSince: jest.fn().mockResolvedValue([]),
        findThreadIdByRfcMessageId: jest.fn(async () => null),
        currentHistoryId: jest.fn().mockResolvedValue('h1'),
        getMessage: jest.fn().mockResolvedValue(ownerGmail),
        ensureLabelIds,
        addLabel,
        renewWatch: jest
          .fn()
          .mockResolvedValue({ expiresAtIso: '2026-12-14T00:00:00Z' }),
      },
    });
    const useCase = new ServeInboundMessagesUseCase(deps);

    await useCase.handleGmailDeliveries([
      delivery({ emailAddress: 'user@example.com', historyId: 'h1' }),
    ]);

    expect(answers).toEqual([
      {
        threadKey: ownerGmail.threadId,
        answeredAtIso: new Date(Number(ownerGmail.internalDate)).toISOString(),
      },
    ]);
    expect(ensureLabelIds).not.toHaveBeenCalled();
    expect(addLabel).not.toHaveBeenCalled();
    expect(runTriage).not.toHaveBeenCalled();
    expect(createTask).not.toHaveBeenCalled();
  });
});
