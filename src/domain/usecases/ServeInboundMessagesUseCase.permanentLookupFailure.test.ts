import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';
import type { InboundServeConfig } from '../services/inboundMessage/inboundServeConfigParse';
import type { InboundServeState } from './adapter-interfaces/InboundServeStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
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
    mailboxAddress: 'placeholder@example.invalid',
    topicName: 'projects/placeholder/topics/gmail',
    subscriptionName: 'projects/placeholder/subscriptions/gmail',
    serviceAccountKeyFilePath: '/placeholder/key',
    userOAuthCredentialsFilePath: '/placeholder/oauth',
    receivedLabelNames: {
      recorded: 'placeholder-recorded',
      newTask: 'placeholder-new-task',
      noAction: 'placeholder-no-action',
    },
  },
  chat: {
    mailboxUserName: 'users/placeholder-mailbox',
    subscriptionName: 'subscriptions/placeholder-chat',
    targetResource: '//chat.googleapis.com/spaces/-',
    eventType: 'google.workspace.chat.message.v1.created',
    notificationTopicName: 'projects/placeholder/topics/chat',
    subscriptionPullName: 'projects/placeholder/subscriptions/chat',
    serviceAccountKeyFilePath: '/placeholder/key',
    userOAuthCredentialsFilePath: '/placeholder/oauth',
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

const ownerPost = (
  messageName: string,
  threadName: string,
  spaceName: string,
) => ({
  message: {
    name: messageName,
    thread: { name: threadName },
    sender: { name: 'users/placeholder-owner' },
    createTime: '2026-12-13T00:00:00Z',
    text: 'placeholder answer',
    space: { name: spaceName, spaceType: 'SPACE' },
  },
});

const delivery = (ackId: string, data: unknown): InboundPushDelivery => ({
  ackId,
  publishTimeIso: '2026-12-13T00:00:00Z',
  attributes: { 'ce-type': 'google.workspace.chat.message.v1.created' },
  dataBase64: Buffer.from(JSON.stringify(data)).toString('base64'),
});

class LookupError extends Error {
  readonly retryable = false;
  readonly status = 403;
}

class StateRepository {
  state: InboundServeState = {
    serviceStartedAtIso: '2026-12-12T23:00:00Z',
    gmailHistoryId: 'placeholder-history',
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

  load() {
    return this.state;
  }

  update(change: (current: InboundServeState) => Partial<InboundServeState>) {
    this.state = { ...this.state, ...change(this.state) };
    return this.state;
  }
}

describe('ServeInboundMessagesUseCase permanent chat lookup failure', () => {
  it('acknowledges the permanent failure and continues to acknowledge the other message', async () => {
    const answers: InboundThreadAnswer[] = [];
    const processed = new Set<string>();
    const spaceLookup = jest
      .fn<Promise<boolean>, [string]>()
      .mockRejectedValueOnce(new LookupError('HTTP 403'))
      .mockResolvedValueOnce(false);
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(async () => undefined),
      createTask: jest.fn(async () => ({
        issueUrl: 'https://placeholder.invalid/tasks/1',
        title: 'placeholder',
      })),
    };
    const triageRepository: InboundTriageRepository = {
      runTriage: withDistinctiveNameExtraction(
        jest.fn(async () => ({
          rawText: JSON.stringify({
            judgements: [
              {
                messageId: 'spaces/placeholder/messages/permanent',
                category: 'ignore',
              },
              {
                messageId: 'spaces/placeholder/messages/other',
                category: 'ignore',
              },
            ],
          }),
          inputTokens: 1,
          outputTokens: 1,
        })),
      ),
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: async (key) => processed.has(key),
      markProcessed: async (keys) => keys.forEach((key) => processed.add(key)),
    };
    const threadAnswerRepository: InboundThreadAnswerRepository = {
      readAnswers: async () => answers,
      recordAnswer: jest.fn(async (answer: InboundThreadAnswer) => {
        answers.push(answer);
      }),
    };
    const processMessages = {
      isProcessed: jest.fn().mockResolvedValue(false),
      execute: (
        input: Parameters<ProcessInboundMessagesUseCase['execute']>[0],
      ) =>
        new ProcessInboundMessagesUseCase({
          skippedMessageLog: { append: jest.fn(async () => undefined) },
          triageRepository,
          taskRepository,
          processedStateRepository,
          threadIdOfRfcMessageId: jest.fn(async () => null),
          threadAnswerRepository,
          chatSpaceRepository: { isDirectMessageSpace: spaceLookup },
        }).execute({ ...input, ownerSenderIds: ['users/placeholder-owner'] }),
    };
    const stateRepository = new StateRepository();
    const acknowledged: string[] = [];
    const dependencies = {
      processMessages,
      project,
      triageModel: 'placeholder-model',
      loadCriteriaText: () => 'placeholder criteria',
      config,
      pushSubscription: {
        pull: jest.fn(),
        acknowledge: jest.fn(async (_name: string, ids: string[]) => {
          acknowledged.push(...ids);
        }),
      },
      gmailApi: {
        listHistoryMessageIds: jest.fn().mockResolvedValue({
          kind: 'ok',
          historyId: 'placeholder-history',
          messageIds: [],
        }),
        listMessageIdsSince: jest.fn().mockResolvedValue([]),
        findThreadIdByRfcMessageId: jest.fn(async () => null),
        currentHistoryId: jest.fn().mockResolvedValue('placeholder-history'),
        getMessage: jest.fn().mockResolvedValue(null),
        ensureLabelIds: jest.fn().mockResolvedValue({}),
        addLabel: jest.fn().mockResolvedValue(undefined),
        renewWatch: jest.fn().mockResolvedValue({
          expiresAtIso: '2026-12-14T00:00:00Z',
        }),
      },
      chatSubscriptionApi: {
        ensureSubscription: jest.fn().mockResolvedValue({
          name: 'subscriptions/placeholder-chat',
          expireTimeIso: '2026-12-14T00:00:00Z',
        }),
      },
      stateRepository,
      stallIssueRepository: {
        findOpenStallIssueUrl: jest.fn().mockResolvedValue(null),
        createStallIssue: jest
          .fn()
          .mockResolvedValue('https://placeholder.invalid/stall'),
      },
      logWriter: { write: jest.fn() },
      clock: { nowIso: jest.fn().mockReturnValue('2026-12-13T00:01:00Z') },
      recordIngestResult: jest.fn().mockResolvedValue(undefined),
      pendingIngestRecordRepository: {
        load: jest.fn().mockResolvedValue([]),
        save: jest.fn().mockResolvedValue(undefined),
      },
      dryRun: false,
      ownerSenderIds: ['users/placeholder-owner'],
    };
    const useCase = new ServeInboundMessagesUseCase(dependencies);

    await expect(
      useCase.handleChatDeliveries([
        delivery(
          'placeholder-ack-permanent',
          ownerPost(
            'spaces/placeholder/messages/permanent',
            'spaces/placeholder/threads/permanent',
            'spaces/placeholder-permanent',
          ),
        ),
        delivery(
          'placeholder-ack-other',
          ownerPost(
            'spaces/placeholder/messages/other',
            'spaces/placeholder/threads/other',
            'spaces/placeholder-other',
          ),
        ),
      ]),
    ).resolves.toBeUndefined();
    expect(acknowledged).toEqual([
      'placeholder-ack-permanent',
      'placeholder-ack-other',
    ]);
  });
});
