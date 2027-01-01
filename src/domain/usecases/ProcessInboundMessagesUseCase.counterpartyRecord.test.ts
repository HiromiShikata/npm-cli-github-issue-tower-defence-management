import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundTaskText } from '../entities/inboundMessage/InboundTaskText';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type {
  InboundTaskRepository,
  InboundTaskSearchScope,
} from './adapter-interfaces/InboundTaskRepository';
import type { InboundNextActionRepository } from './adapter-interfaces/InboundNextActionRepository';
import type {
  InboundTriageRepository,
  InboundTriageRunResult,
} from './adapter-interfaces/InboundTriageRepository';
import type { SentMessage } from '../services/inboundMessage/inboundSentMessageOwner';
import type { CounterpartyRecordTask } from '../services/inboundMessage/inboundCounterpartyKey';
import { counterpartyKeysInRecordText } from '../services/inboundMessage/inboundCounterpartyKey';
import { inboundCounterpartyKeyRulesTestFixture } from '../services/inboundMessage/inboundCounterpartyKeyRules.testFixture';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

type CounterpartyRecordTaskFixture = CounterpartyRecordTask & {
  labels?: string[];
};

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example/projects/1',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};
const projectSearchScope: InboundTaskSearchScope = {
  taskRepository: project.taskRepository,
  projectUrl: project.projectUrl,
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
  triageCategory?: 'action' | 'record';
  threadMatchedTasks?: CandidateTask[];
  searchGroupCandidates?: CandidateTask[];
  searchGroupCandidatesByTerm?: Record<string, CandidateTask[]>;
  taskTexts?: Record<string, InboundTaskText | null>;
  taskTextsBatch?: jest.Mock;
  waitingIssueUrls?: string[];
  counterpartyKeyRules?: typeof inboundCounterpartyKeyRulesTestFixture;
}) => {
  const searchCounterparty = jest.fn(
    async () => options.counterpartyRecordTasks ?? options.counterpartyOwners,
  );
  const commentOnTask = jest.fn(async () => undefined);
  const findTaskTextByIssueUrl = jest.fn(
    async (issueUrl: string) => options.taskTexts?.[issueUrl] ?? null,
  );
  const findTaskTextsByIssueUrls = options.taskTextsBatch;
  const candidatesForTerm = (term: string): CandidateTask[] => {
    const matchingKeyTerm = Object.keys(
      options.searchGroupCandidatesByTerm ?? {},
    ).find((keyTerm) => keyTerm !== '*' && term.includes(keyTerm));
    return (
      options.searchGroupCandidatesByTerm?.[term] ??
      (matchingKeyTerm === undefined
        ? undefined
        : options.searchGroupCandidatesByTerm?.[matchingKeyTerm]) ??
      (options.message?.channel !== 'gmail' &&
      options.searchGroupCandidatesByTerm?.['*']
        ? options.searchGroupCandidatesByTerm['*']
        : (options.searchGroupCandidates ?? []))
    );
  };
  const triageRun = jest.fn<
    Promise<InboundTriageRunResult>,
    [{ model: string; prompt: string }]
  >(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: inboundMessage.messageId,
          category: options.triageCategory ?? 'record',
          candidateIssueUrl:
            options.triageCategory === 'action'
              ? (options.triageIssueUrl ?? 'new')
              : (options.triageIssueUrl ?? 'none'),
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const createTask = jest.fn(async () => owner('99'));
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(async (...args: unknown[]) => {
      const terms = args[1];
      return Array.isArray(terms)
        ? terms.flatMap((term) =>
            typeof term === 'string' ? candidatesForTerm(term) : [],
          )
        : typeof terms === 'string'
          ? candidatesForTerm(terms)
          : [];
    }),
    searchOpenTasksMentioningAny: jest.fn(
      async (_scope: InboundTaskSearchScope, terms: string[]) =>
        Array.from(
          new Map(
            terms.flatMap((term) =>
              candidatesForTerm(term).map((candidate) => [
                candidate.issueUrl,
                candidate,
              ]),
            ),
          ).values(),
        ),
    ),
    searchOpenTasksRecordingConversation: jest.fn(
      async () => options.threadMatchedTasks ?? [],
    ),
    searchOpenTasksMentioningSentMessages: jest.fn(
      async () => options.recipientOwners ?? [],
    ),
    searchOpenTasksMentioningConversationAfterSentMessages: jest.fn(
      async () => [],
    ),
    searchOpenTasksRecordingCounterpartyKeys: searchCounterparty,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    findTaskTextByIssueUrl,
    ...(findTaskTextsByIssueUrls === undefined
      ? {}
      : { findTaskTextsByIssueUrls }),
    commentOnTask,
    createTask,
  };
  const nextActionRepository: InboundNextActionRepository | undefined =
    options.waitingIssueUrls === undefined
      ? undefined
      : {
          findIssueUrlsWithNextActionSet: jest.fn(
            async () => options.waitingIssueUrls ?? [],
          ),
          clearNextActionIfSet: jest.fn(async () => false),
        };
  const result = await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository: {
      runTriage: triageRun,
    } satisfies InboundTriageRepository,
    processedStateRepository: makeProcessedStateRepository(),
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: jest.fn(async () => options.sentMessages ?? []),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
    nextActionRepository,
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [options.message ?? inboundMessage],
    ownMailboxDomains: ownerDomains,
    counterpartyKeyRules:
      options.counterpartyKeyRules ?? inboundCounterpartyKeyRulesTestFixture,
    reserveNewTask: () => true,
  });
  return {
    result,
    searchCounterparty,
    commentOnTask,
    triageRun,
    createTask,
    findTaskTextByIssueUrl,
    findTaskTextsByIssueUrls,
  };
};

describe('counterparty-record use case routing', () => {
  it('uses one counterparty text batch for a search group and preserves candidates', async () => {
    const firstTask = { ...owner('1201'), body: 'No matching counterparty' };
    const secondTask = { ...owner('1202'), body: 'No matching counterparty' };
    const taskTextsBatch = jest.fn(async (issueUrls: string[]) =>
      issueUrls.map((issueUrl) => ({
        issueUrl,
        title:
          issueUrl === firstTask.issueUrl ? firstTask.title : secondTask.title,
        body:
          issueUrl === secondTask.issueUrl
            ? 'Counterparty: sender@company.example'
            : 'No matching counterparty',
        inboundWrittenComments: [],
        otherComments: [],
      })),
    );
    const actual = await executeWith({
      counterpartyOwners: [],
      searchGroupCandidatesByTerm: {
        山田太郎: [firstTask, secondTask],
        '*': [],
      },
      taskTextsBatch,
      message: {
        ...inboundMessage,
        senderDisplayName: '山田太郎',
        subject: '山田太郎さんからご連絡',
      },
      triageIssueUrl: null,
    });

    expect(taskTextsBatch).toHaveBeenCalledTimes(1);
    expect(taskTextsBatch).toHaveBeenCalledWith([
      firstTask.issueUrl,
      secondTask.issueUrl,
    ]);
    expect(actual.findTaskTextByIssueUrl).not.toHaveBeenCalled();
    const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).not.toContain(firstTask.issueUrl);
    expect(prompt).toContain(secondTask.issueUrl);
  });

  it('preserves search group order when batching follows an in-memory match', async () => {
    const lookupTask = { ...owner('1203'), body: 'No matching counterparty' };
    const inMemoryMatch = {
      ...owner('1204'),
      body: 'Counterparty: sender@company.example',
    };
    const taskTextsBatch = jest.fn(async (issueUrls: string[]) =>
      issueUrls.map((issueUrl) => ({
        issueUrl,
        title: lookupTask.title,
        body: 'Counterparty: sender@company.example',
        inboundWrittenComments: [],
        otherComments: [],
      })),
    );
    const actual = await executeWith({
      counterpartyOwners: [],
      searchGroupCandidatesByTerm: {
        山田太郎: [lookupTask, inMemoryMatch],
        '*': [],
      },
      taskTextsBatch,
      message: {
        ...inboundMessage,
        senderDisplayName: '山田太郎',
        subject: '山田太郎さんからご連絡',
      },
      triageIssueUrl: null,
    });

    expect(taskTextsBatch).toHaveBeenCalledWith([lookupTask.issueUrl]);
    const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt.indexOf(lookupTask.issueUrl)).toBeLessThan(
      prompt.indexOf(inMemoryMatch.issueUrl),
    );
  });

  it('records a reply on the task that recorded its deal code', async () => {
    const taskA = owner('301');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...taskA,
          recordedCounterpartyKeys: [
            {
              key: { kind: 'dealCode', value: 'AB012345' },
              recordedAtIso: '2026-12-24T07:00:00Z',
            },
          ],
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'person@sample.example',
        subject: 'Inquiry (AB012345 / printing)',
      },
      triageIssueUrl: null,
    });

    expect(actual.createTask).not.toHaveBeenCalled();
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

  it('records a message on a send-record task in another board repository', async () => {
    const otherRepositoryTask: CounterpartyRecordTask = {
      issueUrl: 'https://github.com/example/other-tasks/issues/777',
      title: 'Other repository task',
      recordedCounterpartyKeys: [
        {
          key: { kind: 'emailDomain', value: 'company.example' },
          recordedAtIso: '2026-12-24T07:00:00Z',
          recipientAddress: 'sender@company.example',
        },
      ],
      replies: [],
    };
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [otherRepositoryTask],
      triageIssueUrl: null,
    });

    expect(actual.searchCounterparty).toHaveBeenCalledWith(
      projectSearchScope,
      expect.any(Array),
      ownerDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );
    expect(actual.createTask).not.toHaveBeenCalled();
    expect(actual.commentOnTask).toHaveBeenCalledWith(
      otherRepositoryTask.issueUrl,
      expect.any(String),
    );
    expect(actual.result.outcomes).toEqual([
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: otherRepositoryTask.issueUrl,
      }),
    ]);
  });

  it.each([
    { name: 'non-waiting person task', waiting: false },
    { name: 'waiting person task', waiting: true },
  ])('$name found only by a spaced display name', async ({ waiting }) => {
    const task = owner(waiting ? '901' : '902');
    const actual = await executeWith({
      counterpartyOwners: [],
      message: {
        ...inboundMessage,
        senderAddress: 'person@company.example',
        senderDisplayName: '山田太郎',
      },
      searchGroupCandidates: [task],
      waitingIssueUrls: waiting ? [task.issueUrl] : [],
      triageIssueUrl: null,
    });

    const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt.includes(task.issueUrl)).toBe(waiting);
  });

  it('does not accept a bulk sender display name even for a waiting task', async () => {
    const task = owner('903');
    const actual = await executeWith({
      counterpartyOwners: [],
      message: {
        ...inboundMessage,
        senderAddress: 'person@company.example',
        senderDisplayName: '山田太郎',
        hasSenderUnsubscribeHeader: true,
      },
      searchGroupCandidates: [task],
      waitingIssueUrls: [task.issueUrl],
      triageIssueUrl: null,
    });

    const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).not.toContain(task.issueUrl);
  });

  it.each([
    {
      name: 'automatic address',
      senderAddress: 'noreply@company.example',
      senderDisplayName: null,
    },
    {
      name: 'relayed sender',
      senderAddress: 'person@company.example',
      senderDisplayName: '山田太郎 via example-group',
    },
  ])(
    'does not accept a task found only by the $name address',
    async ({ senderAddress, senderDisplayName }) => {
      const task = owner(senderAddress.startsWith('noreply') ? '904' : '905');
      const actual = await executeWith({
        counterpartyOwners: [],
        message: { ...inboundMessage, senderAddress, senderDisplayName },
        searchGroupCandidatesByTerm: { [senderAddress]: [task] },
        triageIssueUrl: null,
      });

      const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
      expect(prompt).not.toContain(task.issueUrl);
    },
  );

  it('redirects a new-task judgement to a same-company candidate whose recorded address has another suffix', async () => {
    const taskA = owner('302');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...taskA,
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailDomain', value: 'sample-lights-a.example' },
              recordedAtIso: '2026-12-24T07:00:00Z',
              recipientAddress: 'info@sample-lights-b.example',
            },
          ],
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'person@sample-lights-a.example',
      },
      triageCategory: 'action',
      triageIssueUrl: null,
    });

    expect(actual.createTask).not.toHaveBeenCalled();
    expect(actual.commentOnTask).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.any(String),
    );
    expect(actual.result.outcomes[0]).toEqual(
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
      }),
    );
  });

  it('redirects a new-task judgement to the form-site candidate', async () => {
    const taskA = owner('303');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...taskA,
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailDomain', value: 'sample-housing.example' },
              recordedAtIso: '2026-12-22T02:14:29Z',
            },
          ],
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'person@sample-housing.example',
      },
      triageCategory: 'action',
      triageIssueUrl: null,
    });

    expect(actual.createTask).not.toHaveBeenCalled();
    expect(actual.commentOnTask).toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.any(String),
    );
    expect(actual.result.outcomes[0]).toEqual(
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
      }),
    );
  });

  it('redirects a new-task judgement to the latest same-domain send task', async () => {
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
      triageCategory: 'action',
    });

    expect(actual.createTask).not.toHaveBeenCalled();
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

  it('does not offer a keyless task as a counterparty record candidate', async () => {
    const keylessTask = owner('72');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...keylessTask,
          body: 'This task has no counterparty identifier.',
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'person@client.example',
      },
      triageIssueUrl: null,
    });

    expect(actual.commentOnTask).not.toHaveBeenCalledWith(
      keylessTask.issueUrl,
      expect.anything(),
    );
    expect(actual.triageRun).toHaveBeenCalledTimes(1);
    const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).not.toContain(keylessTask.issueUrl);
  });

  it('keeps ten-or-more counterparty candidates ahead of the per-message limit', async () => {
    const counterpartyRecordTasks = Array.from({ length: 2 }, (_, index) => {
      const issueTask = owner(`${100 + index}`);
      return {
        ...issueTask,
        recordedCounterpartyKeys: [
          {
            key: { kind: 'emailDomain' as const, value: 'client.example' },
            recordedAtIso: `2026-12-24T07:0${index}:00Z`,
            recipientAddress: `person${index}@client.example`,
          },
        ],
        replies: [
          {
            key: { kind: 'emailDomain' as const, value: 'client.example' },
            repliedAtIso: `2026-12-24T07:1${index}:00Z`,
          },
        ],
      };
    });
    const threadMatchedTasks = Array.from({ length: 10 }, (_, index) =>
      owner(`${200 + index}`),
    );
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks,
      threadMatchedTasks,
      message: {
        ...inboundMessage,
        senderAddress: 'reply@client.example',
      },
    });

    const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
    for (const task of counterpartyRecordTasks)
      expect(prompt).toContain(task.issueUrl);
  });

  it('includes all replied platform tasks as ranked triage candidates', async () => {
    const tasks = ['110', '111'].map((issueNumber, index) => ({
      ...owner(issueNumber),
      recordedCounterpartyKeys: [
        {
          key: { kind: 'platformRoomId' as const, value: 'Z900001' },
          recordedAtIso: `2026-12-24T07:0${index}:00Z`,
        },
      ],
      replies: [
        {
          key: { kind: 'platformRoomId' as const, value: 'Z900001' },
          repliedAtIso: `2026-12-24T07:1${index}:00Z`,
        },
      ],
    }));
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: tasks,
      message: {
        ...inboundMessage,
        subject: '【SERVICE-B】1件の交渉ルームに新着メッセージがあります',
        body: '交渉ルーム Z900001',
      },
    });

    const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
    for (const task of tasks) expect(prompt).toContain(task.issueUrl);
    expect(prompt).toContain('latest send to this counterparty');
    expect(prompt).toContain('earlier send to this counterparty');
  });

  it('omits a Story task from ranked candidates when a regular task has the same record', async () => {
    const key = { kind: 'emailDomain' as const, value: 'client.example' };
    const record = {
      key,
      recordedAtIso: '2026-12-24T07:00:00Z',
      recipientAddress: 'person1@client.example',
    };
    const replied = {
      key,
      repliedAtIso: '2026-12-24T07:30:00Z',
    };
    const storyTask = { ...owner('120'), labels: ['story'] };
    const regularTask = owner('121');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...storyTask,
          recordedCounterpartyKeys: [record],
          replies: [replied],
        },
        {
          ...regularTask,
          recordedCounterpartyKeys: [record],
          replies: [replied],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'person2@client.example',
      },
    });

    const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).toContain(regularTask.issueUrl);
    expect(prompt).not.toContain(storyTask.issueUrl);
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
    expect(actual.triageRun).not.toHaveBeenCalled();
    expect(actual.result.outcomes).toEqual([
      expect.objectContaining({
        outcome: 'threadMatchedWoken',
        issueUrl: taskA.issueUrl,
      }),
    ]);
  });

  it.each([
    {
      name: 'routes a role-address reply by its exact recorded address',
      recordedKey: {
        kind: 'emailAddress' as const,
        value: 'info@manufacturer.example',
      },
      recipientAddress: 'info@manufacturer.example',
      expectedTaskUrl: 'https://github.com/example/tasks/issues/73',
      expectedTriageCalls: 0,
      expectedCreateCalls: 0,
    },
    {
      name: 'does not route an unrecorded role address by its company domain',
      recordedKey: {
        kind: 'emailDomain' as const,
        value: 'manufacturer.example',
      },
      recipientAddress: 'contact@manufacturer.example',
      expectedTaskUrl: null,
      expectedTriageCalls: 1,
      expectedCreateCalls: 0,
    },
  ])(
    '$name',
    async ({
      recordedKey,
      recipientAddress,
      expectedTaskUrl,
      expectedTriageCalls,
      expectedCreateCalls,
    }) => {
      const taskA = owner('73');
      const actual = await executeWith({
        counterpartyOwners: [],
        counterpartyRecordTasks: [
          {
            ...taskA,
            recordedCounterpartyKeys: [
              {
                key: recordedKey,
                recordedAtIso: '2026-12-24T07:00:00Z',
                recipientAddress,
              },
            ],
            replies: [],
          },
        ],
        message: {
          ...inboundMessage,
          senderAddress: 'info@manufacturer.example',
          threadHeaders: 'replyHeader',
          sentAtIso: '2026-12-24T08:00:00Z',
        },
        triageIssueUrl: null,
      });

      if (expectedTaskUrl === null)
        expect(actual.commentOnTask).not.toHaveBeenCalledWith(
          taskA.issueUrl,
          expect.anything(),
        );
      else
        expect(actual.commentOnTask).toHaveBeenCalledWith(
          expectedTaskUrl,
          expect.any(String),
        );
      expect(actual.createTask).toHaveBeenCalledTimes(expectedCreateCalls);
      expect(actual.triageRun).toHaveBeenCalledTimes(expectedTriageCalls);
    },
  );

  it('does not route a role-address notice by its exact recorded address', async () => {
    const taskA = owner('74');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...taskA,
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailAddress', value: 'info@manufacturer.example' },
              recordedAtIso: '2026-12-24T07:00:00Z',
              recipientAddress: 'info@manufacturer.example',
            },
          ],
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'info@manufacturer.example',
        threadHeaders: 'noReplyHeader',
        sentAtIso: '2026-12-24T08:00:00Z',
      },
      triageIssueUrl: null,
    });

    expect(actual.commentOnTask).not.toHaveBeenCalledWith(
      taskA.issueUrl,
      expect.anything(),
    );
    expect(actual.createTask).not.toHaveBeenCalled();
    expect(actual.triageRun).toHaveBeenCalledTimes(1);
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

  it('routes away from a Story issue whose send record is later than the regular record', async () => {
    const storyTask = owner('38763');
    const regularTask = owner('38764');
    const regularKeys = [
      {
        key: { kind: 'emailDomain' as const, value: 'client.example' },
        recordedAtIso: '2026-12-24T07:00:00Z',
        recipientAddress: 'person1@client.example',
      },
    ];
    const storyKeys = [
      {
        key: { kind: 'emailDomain' as const, value: 'client.example' },
        recordedAtIso: '2026-12-24T07:30:00Z',
        recipientAddress: 'person1@client.example',
      },
    ];
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...storyTask,
          labels: ['story'],
          recordedCounterpartyKeys: storyKeys,
          replies: [],
        },
        {
          ...regularTask,
          recordedCounterpartyKeys: regularKeys,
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
        projectSearchScope,
        expect.any(Array),
        ownerDomains,
        inboundCounterpartyKeyRulesTestFixture,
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

  it('gates search-group candidates by task text and resolves candidates through the text reader', async () => {
    const bodyMatch = {
      ...owner('130'),
      body: 'No counterparty identifier here.',
    };
    const bodyMatchWithSender = {
      ...owner('131'),
      body: 'Sender: sender@company.example',
    };
    const sendCommentMatch = {
      ...owner('132'),
      body: 'No sender in the body.',
    };
    const receivedCommentOnly = {
      ...owner('133'),
      body: 'No sender in the body.',
    };
    const unreadable = { ...owner('134'), body: 'No sender in the body.' };
    const keyTermMatch = {
      ...owner('135'),
      title: '[ABC-1] unrelated task title',
      body: 'No sender in the body.',
    };
    const actual = await executeWith({
      counterpartyOwners: [],
      searchGroupCandidatesByTerm: {
        山田太郎: [
          bodyMatch,
          sendCommentMatch,
          receivedCommentOnly,
          unreadable,
        ],
        'sender@company.example': [bodyMatchWithSender],
        'ABC-1': [keyTermMatch],
        '*': [],
      },
      taskTexts: {
        [sendCommentMatch.issueUrl]: {
          issueUrl: sendCommentMatch.issueUrl,
          title: sendCommentMatch.title,
          body: sendCommentMatch.body ?? '',
          inboundWrittenComments: [],
          otherComments: ['Sent to sender@company.example'],
        },
        [receivedCommentOnly.issueUrl]: {
          issueUrl: receivedCommentOnly.issueUrl,
          title: receivedCommentOnly.title,
          body: receivedCommentOnly.body ?? '',
          inboundWrittenComments: [],
          otherComments: [
            '2026-12-01T10:00:00Z From: sender@company.example を受信した評価',
          ],
        },
        [unreadable.issueUrl]: null,
      },
      message: {
        ...inboundMessage,
        senderAddress: 'sender@company.example',
        senderDisplayName: '山田太郎',
        subject: '[ABC-1] 山田太郎さんからご連絡',
      },
    });

    const prompt = actual.triageRun.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).not.toContain(bodyMatch.issueUrl);
    expect(prompt).toContain(bodyMatchWithSender.issueUrl);
    expect(prompt).toContain(sendCommentMatch.issueUrl);
    expect(prompt).not.toContain(receivedCommentOnly.issueUrl);
    expect(prompt).not.toContain(unreadable.issueUrl);
    expect(prompt).toContain(keyTermMatch.issueUrl);
    expect(actual.findTaskTextByIssueUrl).not.toHaveBeenCalledWith(
      keyTermMatch.issueUrl,
    );
  });

  it('keeps ranked counterparty candidates', async () => {
    const ranked = {
      ...owner('136'),
      recordedCounterpartyKeys: [
        {
          key: { kind: 'emailDomain' as const, value: 'company.example' },
          recordedAtIso: '2026-12-24T07:00:00Z',
        },
      ],
      replies: [],
    };
    const rankedActual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [ranked],
      message: { ...inboundMessage, senderAddress: 'sender@company.example' },
    });
    expect(rankedActual.triageRun.mock.calls[0]?.[0].prompt ?? '').toContain(
      ranked.issueUrl,
    );
  });

  it('does not gate non-Gmail search-group candidates', async () => {
    const chatCandidate = owner('137');
    const chatActual = await executeWith({
      counterpartyOwners: [],
      searchGroupCandidatesByTerm: {
        'Chat Partner': [chatCandidate],
        '*': [chatCandidate],
      },
      message: {
        ...inboundMessage,
        channel: 'slack',
        senderAddress: 'sender@company.example',
        senderDisplayName: 'Chat Partner',
        subject: '[Chat Partner] Reply',
      },
    });
    expect(chatActual.triageRun.mock.calls[0]?.[0].prompt ?? '').toContain(
      chatCandidate.issueUrl,
    );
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

describe('portal relay company-name routing', () => {
  it('routes a portal relay reply to the task that sent to the company, not the relay address', async () => {
    const sendTask = owner('95');
    const relayAddressTask = owner('96');
    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...sendTask,
          recordedCounterpartyKeys: [
            {
              key: { kind: 'companyName', value: 'サンプルA' },
              recordedAtIso: '2026-12-24T07:00:00Z',
            },
          ],
          replies: [],
        },
        {
          ...relayAddressTask,
          recordedCounterpartyKeys: [
            {
              key: { kind: 'emailDomain', value: 'portal-relay.example' },
              recordedAtIso: '2026-12-24T07:00:00Z',
              recipientAddress: 'reply@portal-relay.example',
            },
          ],
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'reply@portal-relay.example',
        subject:
          '【ポータル】株式会社サンプルＡ（サンプル）からのお問い合わせの返信',
      },
      triageIssueUrl: null,
    });

    expect(actual.triageRun).not.toHaveBeenCalled();
    expect(actual.commentOnTask).toHaveBeenCalledWith(
      sendTask.issueUrl,
      expect.any(String),
    );
    expect(actual.commentOnTask).not.toHaveBeenCalledWith(
      relayAddressTask.issueUrl,
      expect.any(String),
    );
  });

  it('routes a second portal relay reply to the send record, not an earlier received-from mention', async () => {
    const sendTask = owner('97');
    const reportTask = owner('98');
    const sendRecordText =
      '2026-12-25T03:58:51Z 株式会社サンプルＡ 宛（ポータルのフォーム）';
    const reportRecordText =
      '2026-12-26T00:49:04Z のポータルの「株式会社サンプルＡ（サンプル）からのお問い合わせの返信」';
    const sendRecordKeys = counterpartyKeysInRecordText(
      sendRecordText,
      ownerDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );
    const reportRecordKeys = counterpartyKeysInRecordText(
      reportRecordText,
      ownerDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );
    const companyKey = sendRecordKeys[0];
    expect(companyKey).toEqual({ kind: 'companyName', value: 'サンプルA' });
    expect(reportRecordKeys).toEqual([]);

    const actual = await executeWith({
      counterpartyOwners: [],
      counterpartyRecordTasks: [
        {
          ...sendTask,
          recordedCounterpartyKeys: sendRecordKeys.map((key) => ({
            key,
            recordedAtIso: '2026-12-25T03:58:51Z',
            commentCreatedAtIso: '2026-12-25T03:58:51Z',
          })),
          replies: [
            {
              key: companyKey,
              repliedAtIso: '2026-12-25T04:30:00Z',
            },
          ],
        },
        {
          ...reportTask,
          recordedCounterpartyKeys: reportRecordKeys.map((key) => ({
            key,
            recordedAtIso: '2026-12-26T00:49:04Z',
            commentCreatedAtIso: '2026-12-26T00:49:04Z',
          })),
          replies: [],
        },
      ],
      message: {
        ...inboundMessage,
        senderAddress: 'reply@portal-relay.example',
        sentAtIso: '2026-12-26T01:00:00Z',
        subject:
          '【ポータル】株式会社サンプルＡ（サンプル）からのお問い合わせの返信',
      },
      triageIssueUrl: null,
    });

    expect(actual.triageRun).not.toHaveBeenCalled();
    expect(actual.commentOnTask).toHaveBeenCalledWith(
      sendTask.issueUrl,
      expect.any(String),
    );
    expect(actual.commentOnTask).not.toHaveBeenCalledWith(
      reportTask.issueUrl,
      expect.any(String),
    );
  });
});
