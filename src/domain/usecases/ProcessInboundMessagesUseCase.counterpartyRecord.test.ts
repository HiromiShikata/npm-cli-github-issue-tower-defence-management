import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type {
  InboundTriageRepository,
  InboundTriageRunResult,
} from './adapter-interfaces/InboundTriageRepository';
import type { SentMessage } from '../services/inboundMessage/inboundSentMessageOwner';
import type { CounterpartyRecordTask } from '../services/inboundMessage/inboundCounterpartyKey';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

type CounterpartyRecordTaskFixture = CounterpartyRecordTask & {
  labels?: string[];
};

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};
const ownerDomains = ['own-mailbox.example'];
const inboundMessage: InboundMessage = {
  messageId: 'message0000000002',
  channel: 'gmail',
  conversationId: 'thread0000000002',
  senderAddress: 'sender@company.example',
  senderDisplayName: null,
  sentAtIso: '2026-12-24T08:00:00Z',
  subject: 'Reply',
  body: 'Reply body',
  labelIds: [],
  isSentByMailbox: false,
};
const owner = (issueNumber: string): CandidateTask => ({
  issueUrl: `https://github.com/example/tasks/issues/${issueNumber}`,
  title: `Counterparty record ${issueNumber}`,
});
const makeProcessedStateRepository = (): InboundProcessedStateRepository => ({
  isProcessed: async () => false,
  markProcessed: jest.fn(async () => undefined),
});

const executeWith = async (options: {
  counterpartyOwners: CandidateTask[];
  counterpartyRecordTasks?: CounterpartyRecordTaskFixture[];
  message?: InboundMessage;
  recipientOwners?: CandidateTask[];
  sentMessages?: SentMessage[];
  triageIssueUrl?: string | null;
}) => {
  const searchCounterparty = jest.fn(
    async () => options.counterpartyRecordTasks ?? options.counterpartyOwners,
  );
  const commentOnTask = jest.fn(async () => undefined);
  const triageRun = jest.fn<
    Promise<InboundTriageRunResult>,
    [{ model: string; prompt: string }]
  >(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: inboundMessage.messageId,
          category: 'record',
          candidateIssueUrl: options.triageIssueUrl ?? 'none',
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages: jest.fn(
      async () => options.recipientOwners ?? [],
    ),
    searchOpenTasksMentioningConversationAfterSentMessages: jest.fn(
      async () => [],
    ),
    searchOpenTasksRecordingCounterpartyKeys: searchCounterparty,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask: jest.fn(async () => owner('99')),
  };
  const result = await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository: {
      runTriage: triageRun,
    } satisfies InboundTriageRepository,
    processedStateRepository: makeProcessedStateRepository(),
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: jest.fn(async () => options.sentMessages ?? []),
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [options.message ?? inboundMessage],
    ownMailboxDomains: ownerDomains,
    reserveNewTask: () => true,
  });
  return { result, searchCounterparty, commentOnTask, triageRun };
};

describe('counterparty-record use case routing', () => {
  it('creates a new task for a different sender at the same domain', async () => {
    const taskA = owner('70');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...taskA,
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailDomain', value: 'client.example' },
              recordedAtIso: '2026-12-24T07:00:00Z',
              recipientAddress: 'person1@client.example',
            },
          ],
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'person2@client.example',
        sentAtIso: '2026-12-24T08:00:00Z',
      },
      triageIssueUrl: null,
    });

    expect(actual.commentOnTask).not.toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.any(String),
    );
    expect(actual.result.outcomes).not.toEqual([
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
      }),
    ]);
  });

  it('routes the exact recorded recipient address to its task', async () => {
    const taskA = owner('70');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...taskA,
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailDomain', value: 'client.example' },
              recordedAtIso: '2026-12-24T07:00:00Z',
              recipientAddress: 'person1@client.example',
            },
          ],
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'person1@client.example',
        sentAtIso: '2026-12-24T08:00:00Z',
      },
      triageIssueUrl: null,
    });

    expect(actual.commentOnTask).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.any(String),
    );
    expect(actual.result.outcomes).toEqual([
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
      }),
    ]);
  });

  it('routes the recorded sender address to the task that recorded its send', async () => {
    const taskA = owner('71');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...taskA,
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailDomain', value: 'client.example' },
              recordedAtIso: '2026-12-24T07:00:00Z',
              recipientAddress: 'person1@client.example',
            },
          ],
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'person1@client.example',
        sentAtIso: '2026-12-24T08:00:00Z',
      },
      triageIssueUrl: null,
    });

    expect(actual.commentOnTask).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.any(String),
    );
    expect(actual.result.outcomes).toEqual([
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
      }),
    ]);
  });

  it('routes away from a Story issue when another task recorded the same send', async () => {
    const storyTask = owner('38763');
    const regularTask = owner('38764');
    const recordedCounterpartyKeys = [
      {
        key: { kind: 'emailDomain' as const, value: 'client.example' },
        recordedAtIso: '2026-12-24T07:00:00Z',
        recipientAddress: 'person1@client.example',
      },
    ];
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...storyTask,
          labels: ['story'],
          recordedCounterpartyKeys,
          replies: [],
        },
        {
          ...regularTask,
          recordedCounterpartyKeys,
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'person1@client.example',
        sentAtIso: '2026-12-24T08:00:00Z',
      },
      triageIssueUrl: storyTask.issueUrl,
    });

    expect(actual.commentOnTask).toHaveBeenCalledWith(
      regularTask.issueUrl,
      expect.any(String),
    );
    expect(actual.commentOnTask).not.toHaveBeenCalledWith(
      storyTask.issueUrl,
      expect.any(String),
    );
    expect(actual.result.outcomes).toEqual([
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: regularTask.issueUrl,
      }),
    ]);
  });

  it('keeps routing to a Story issue when it is the only task recording the send', async () => {
    const storyTask = owner('38763');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...storyTask,
          labels: ['story'],
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailDomain', value: 'client.example' },
              recordedAtIso: '2026-12-24T07:00:00Z',
              recipientAddress: 'person1@client.example',
            },
          ],
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'person1@client.example',
        sentAtIso: '2026-12-24T08:00:00Z',
      },
      triageIssueUrl: null,
    });

    expect(actual.commentOnTask).toHaveBeenCalledWith(
      storyTask.issueUrl,
      expect.any(String),
    );
    expect(actual.result.outcomes).toEqual([
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: storyTask.issueUrl,
      }),
    ]);
  });

  it('routes one owner, preserves ambiguity, and keeps the base no-record path', async () => {
    const cases = [
      { name: 'single owner', owners: [owner('1')], expectedTriageCalls: 0 },
      {
        name: 'two owners',
        owners: [owner('2'), owner('3')],
        expectedTriageCalls: 1,
      },
      { name: 'no owner', owners: [], expectedTriageCalls: 1 },
    ];

    for (const testCase of cases) {
      const actual = await executeWith({
        counterpartyOwners: testCase.owners,
        triageIssueUrl: null,
      });
      expect(actual.searchCounterparty).toHaveBeenCalledWith(
        project.taskRepository,
        expect.any(Array),
        ownerDomains,
      );
      expect(actual.triageRun).toHaveBeenCalledTimes(
        testCase.expectedTriageCalls,
      );
      if (testCase.name === 'single owner') {
        expect(actual.commentOnTask).toHaveBeenCalledWith(
          testCase.owners[0]?.issueUrl,
          expect.any(String),
        );
        expect(actual.result.outcomes).toEqual([
          expect.objectContaining({
            outcome: 'threadMatchedWoken',
            issueUrl: testCase.owners[0]?.issueUrl,
          }),
        ]);
      }
      if (testCase.name === 'two owners') {
        const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
        for (const candidate of testCase.owners)
          expect(prompt).toContain(candidate.issueUrl);
        expect(actual.result.outcomes).not.toEqual([
          expect.objectContaining({ outcome: 'threadMatchedWoken' }),
        ]);
      }
    }
  });

  it('keeps both counterparty and recipient owners when they conflict', async () => {
    const counterpartyOwner = owner('10');
    const recipientOwner = owner('11');
    const actual = await executeWith({
      counterpartyOwners: [counterpartyOwner],
      recipientOwners: [recipientOwner],
      sentMessages: [
        {
          sentMessageId: 'sent-message-0001',
          sentAtIso: '2026-12-24T07:00:00Z',
          recipientAddresses: ['sender@company.example'],
        },
      ],
      triageIssueUrl: null,
    });

    expect(actual.triageRun).toHaveBeenCalledTimes(1);
    const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).toContain(counterpartyOwner.issueUrl);
    expect(prompt).toContain(recipientOwner.issueUrl);
    expect(actual.result.outcomes).not.toEqual([
      expect.objectContaining({ outcome: 'threadMatchedWoken' }),
    ]);
  });
});

describe('company-name match on a call notice', () => {
  it('routes the voicemail to the task that recorded the company name before the call', async () => {
    const callNotice: InboundMessage = {
      ...inboundMessage,
      messageId: 'message0000000009',
      senderAddress: 'notification@voicemail.example',
      subject: '(0312345678)さんから留守電メッセージ(17:27)',
      body: 'お世話になります株式会社サンプル工業の山田と申します。',
    };
    const nameOwner = owner('61');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          issueUrl: nameOwner.issueUrl,
          title: nameOwner.title,
          recordedCounterpartyKeys: [
            {
              key: { kind: 'companyName', value: 'サンプル工業' },
              recordedAtIso: '2026-12-24T07:00:00Z',
            },
          ],
        },
      ],
      message: callNotice,
      triageIssueUrl: null,
    });
    expect(actual.commentOnTask).toHaveBeenCalledWith(
      nameOwner.issueUrl,
      expect.any(String),
    );
    expect(actual.result.outcomes).toEqual([
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: nameOwner.issueUrl,
      }),
    ]);
  });
});
