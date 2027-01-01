import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTaskText } from '../entities/inboundMessage/InboundTaskText';
import type {
  CounterpartyKey,
  CounterpartyRecordTask,
} from '../services/inboundMessage/inboundCounterpartyKey';
import type { InboundCommentLock } from './adapter-interfaces/InboundCommentLock';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type {
  InboundTaskRepository,
  InboundTaskSearchScope,
} from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { gmailMessageToInboundMessage } from '../services/inboundMessage/inboundGmailMessage';
import { inboundCounterpartyKeyRulesTestFixture } from '../services/inboundMessage/inboundCounterpartyKeyRules.testFixture';
import { inboundTaskCommentHeaderOf } from '../services/inboundMessage/inboundTaskComment';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example/tasks',
  projectUrl: 'https://github.com/users/example/projects/1',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};
const ownMailboxDomains = ['own-mailbox.example'];
const OWNER_FORWARDING_ADDRESS = 'owner-placeholder@gmail.com';
const STRANGER_ADDRESS = 'stranger-placeholder@gmail.com';

const rawGmailMessage = (
  id: string,
  from: string,
  subject: string,
  text: string,
) =>
  gmailMessageToInboundMessage({
    id,
    threadId: `${id}-thread`,
    internalDate: '1798710768000',
    labelIds: ['INBOX'],
    payload: {
      headers: [
        { name: 'From', value: from },
        { name: 'Subject', value: subject },
      ],
      mimeType: 'text/plain',
      body: { data: Buffer.from(text, 'utf8').toString('base64url') },
    },
  });

const smsMessage = rawGmailMessage(
  'sms-message-0001',
  OWNER_FORWARDING_ADDRESS,
  'SMS from 191',
  'From: 191\n\nCarrier notice: the daily data allowance is used up.',
);
const strangerSmsMessage = rawGmailMessage(
  'stranger-message-0001',
  STRANGER_ADDRESS,
  'SMS from 191',
  'From: 191\n\nCarrier notice: the daily data allowance is used up.',
);
const companyMessage: InboundMessage = {
  messageId: 'message-0002',
  channel: 'gmail',
  conversationId: 'thread-0002',
  senderAddress: 'sender@company.example',
  senderDisplayName: null,
  sentAtIso: '2026-12-31T09:00:00.000Z',
  subject: 'Reply',
  body: 'Reply body',
  labelIds: [],
  isSentByMailbox: false,
};

const ownerRecordedTaskUrl = 'https://github.com/example/tasks/issues/101';
const originRecordedTaskUrl = 'https://github.com/example/tasks/issues/102';
const ownerRecordedTask: CounterpartyRecordTask = {
  issueUrl: ownerRecordedTaskUrl,
  title: 'Task recording the forwarding address',
  recordedCounterpartyKeys: [
    {
      key: { kind: 'emailAddress', value: OWNER_FORWARDING_ADDRESS },
      recordedAtIso: '2026-12-24T07:00:00Z',
    },
  ],
  replies: [],
};
const originRecordedTask: CounterpartyRecordTask = {
  issueUrl: originRecordedTaskUrl,
  title: 'Task recording the SMS origin',
  recordedCounterpartyKeys: [
    {
      key: { kind: 'smsOrigin', value: '191' },
      recordedAtIso: '2026-12-24T07:00:00Z',
    },
  ],
  replies: [],
};
const createdTask: CandidateTask = {
  issueUrl: 'https://github.com/example/tasks/issues/202',
  title: 'SMS from 191',
};

const isOwnerAddressKey = (key: CounterpartyKey): boolean =>
  key.kind === 'emailAddress' && key.value === OWNER_FORWARDING_ADDRESS;
const isSmsOriginKey = (key: CounterpartyKey): boolean =>
  key.kind === 'smsOrigin';

const recordedTasksOfDefault = (
  keys: CounterpartyKey[],
): CounterpartyRecordTask[] => [
  ...(keys.some(isOwnerAddressKey) ? [ownerRecordedTask] : []),
  ...(keys.some((key) => isSmsOriginKey(key) && key.value === '191')
    ? [originRecordedTask]
    : []),
];

const createInMemoryCommentLock = (): InboundCommentLock => {
  const queues = new Map<string, Promise<void>>();
  return {
    withLock: async <T>(lockKey: string, action: () => Promise<T>) => {
      const previous = queues.get(lockKey) ?? Promise.resolve();
      let release: () => void = () => undefined;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      queues.set(
        lockKey,
        previous.then(() => current),
      );
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
};

const executeWith = async (options: {
  message: InboundMessage;
  triageCategory: 'action' | 'record';
  triageIssueUrl: string | null;
  recordedTasksFor?: (keys: CounterpartyKey[]) => CounterpartyRecordTask[];
  taskTexts?: Record<string, InboundTaskText>;
  writtenComments?: Map<string, string[]>;
  processedKeys?: Set<string>;
  commentLock?: InboundCommentLock;
  commentDelayMilliseconds?: number;
  taskLookupError?: Error;
  mentionCandidates?: CandidateTask[];
  conversationTasks?: CandidateTask[];
}) => {
  const recordedTasksFor = options.recordedTasksFor ?? recordedTasksOfDefault;
  const writtenComments =
    options.writtenComments ?? new Map<string, string[]>();
  const searchCounterparty = jest.fn(
    async (
      _scope: InboundTaskSearchScope,
      keys: CounterpartyKey[],
    ): Promise<CounterpartyRecordTask[]> => recordedTasksFor(keys),
  );
  const searchMentioning = jest.fn(
    async (
      _scope: InboundTaskSearchScope,
      _terms: string | string[],
    ): Promise<CandidateTask[]> => options.mentionCandidates ?? [],
  );
  const commentOnTask = jest.fn(async (issueUrl: string, body: string) => {
    if (options.commentDelayMilliseconds !== undefined)
      await new Promise((resolve) =>
        setTimeout(resolve, options.commentDelayMilliseconds),
      );
    writtenComments.set(issueUrl, [
      ...(writtenComments.get(issueUrl) ?? []),
      body,
    ]);
  });
  const createTask = jest.fn(async () => createdTask);
  const findTaskTextByIssueUrl = jest.fn(
    async (
      issueUrl: string,
      lookupOptions?: { rethrowOnError?: boolean },
    ): Promise<InboundTaskText | null> => {
      if (options.taskLookupError !== undefined) {
        if (lookupOptions?.rethrowOnError === true)
          throw options.taskLookupError;
        return null;
      }
      const fixed = options.taskTexts?.[issueUrl];
      if (fixed !== undefined) return fixed;
      const comments = writtenComments.get(issueUrl);
      return comments === undefined
        ? null
        : {
            issueUrl,
            title: 'task',
            body: '',
            inboundWrittenComments: comments,
            otherComments: [],
          };
    },
  );
  const triageRun = jest.fn(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: options.message.messageId,
          category: options.triageCategory,
          candidateIssueUrl:
            options.triageIssueUrl ??
            (options.triageCategory === 'action' ? 'new' : 'none'),
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));
  const processedKeys = options.processedKeys ?? new Set<string>();
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (messageKey: string) => processedKeys.has(messageKey),
    markProcessed: async (messageKeys: string[]) => {
      for (const messageKey of messageKeys) processedKeys.add(messageKey);
    },
  };
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: searchMentioning,
    searchOpenTasksMentioningAny: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(
      async () => options.conversationTasks ?? [],
    ),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    searchOpenTasksMentioningConversationAfterSentMessages: jest.fn(
      async () => [],
    ),
    searchOpenTasksRecordingCounterpartyKeys: searchCounterparty,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    findTaskTextByIssueUrl,
    commentOnTask,
    createTask,
  };
  const triageRepository: InboundTriageRepository = {
    runTriage: triageRun,
  } satisfies InboundTriageRepository;
  const result = await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: jest.fn(async () => []),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
    commentLock: options.commentLock,
  }).execute({
    project,
    triageModel: 'claude-haiku-5-5',
    criteriaText: 'criteria',
    messages: [options.message],
    ownMailboxDomains,
    counterpartyKeyRules: inboundCounterpartyKeyRulesTestFixture,
    reserveNewTask: () => true,
  });
  return {
    result,
    searchCounterparty,
    searchMentioning,
    commentOnTask,
    createTask,
  };
};

describe('forwarded SMS counterpart', () => {
  it('does not search open tasks by the forwarding address as a sender term', async () => {
    const actual = await executeWith({
      message: smsMessage,
      triageCategory: 'record',
      triageIssueUrl: null,
    });

    const searchedTerms = actual.searchMentioning.mock.calls.flatMap(
      ([, terms]) => (Array.isArray(terms) ? terms : [terms]),
    );
    expect(
      searchedTerms.some((term) =>
        String(term).includes(OWNER_FORWARDING_ADDRESS),
      ),
    ).toBe(false);
    expect(
      actual.searchCounterparty.mock.calls
        .flatMap(([, keys]) => keys)
        .some(isOwnerAddressKey),
    ).toBe(false);
  });

  it('records a forwarded SMS on a task that recorded the same SMS origin', async () => {
    const actual = await executeWith({
      message: smsMessage,
      triageCategory: 'record',
      triageIssueUrl: originRecordedTaskUrl,
    });

    expect(actual.commentOnTask).toHaveBeenCalledWith(
      originRecordedTaskUrl,
      expect.any(String),
    );
  });

  it('does not record a forwarded SMS on a task that only holds the forwarding address', async () => {
    const actual = await executeWith({
      message: smsMessage,
      triageCategory: 'record',
      triageIssueUrl: ownerRecordedTaskUrl,
    });

    expect(actual.commentOnTask).not.toHaveBeenCalledWith(
      ownerRecordedTaskUrl,
      expect.any(String),
    );
  });

  it('creates a task for a forwarded SMS judged to need work instead of commenting on a counterpart task', async () => {
    const actual = await executeWith({
      message: smsMessage,
      triageCategory: 'action',
      triageIssueUrl: originRecordedTaskUrl,
    });

    expect(actual.commentOnTask).not.toHaveBeenCalled();
    expect(actual.createTask).toHaveBeenCalledTimes(1);
  });

  it('records a forwarded SMS from a sender other than the mailbox on the SMS origin task', async () => {
    const actual = await executeWith({
      message: strangerSmsMessage,
      triageCategory: 'record',
      triageIssueUrl: originRecordedTaskUrl,
    });

    expect(
      actual.searchCounterparty.mock.calls
        .flatMap(([, keys]) => keys)
        .filter(isSmsOriginKey),
    ).toEqual([{ kind: 'smsOrigin', value: '191' }]);
    expect(actual.commentOnTask).toHaveBeenCalledWith(
      originRecordedTaskUrl,
      expect.any(String),
    );
  });
});

describe('duplicate comment guard', () => {
  const companyRecordedTask: CounterpartyRecordTask = {
    issueUrl: ownerRecordedTaskUrl,
    title: 'Company task',
    recordedCounterpartyKeys: [
      {
        key: { kind: 'emailAddress', value: 'sender@company.example' },
        recordedAtIso: '2026-12-24T07:00:00Z',
      },
    ],
    replies: [],
  };
  const recordsCompanyTask = (): CounterpartyRecordTask[] => [
    companyRecordedTask,
  ];

  it('does not write a message again when the task already holds its comment', async () => {
    const writtenComments = new Map<string, string[]>([
      [ownerRecordedTaskUrl, [inboundTaskCommentHeaderOf(companyMessage)]],
    ]);
    const actual = await executeWith({
      message: companyMessage,
      triageCategory: 'record',
      triageIssueUrl: ownerRecordedTaskUrl,
      recordedTasksFor: recordsCompanyTask,
      writtenComments,
    });

    expect(actual.commentOnTask).not.toHaveBeenCalled();
  });

  it('writes a message once across two runs when the processed mark did not persist', async () => {
    const writtenComments = new Map<string, string[]>();
    const options = {
      message: companyMessage,
      triageCategory: 'record' as const,
      triageIssueUrl: ownerRecordedTaskUrl,
      recordedTasksFor: recordsCompanyTask,
      writtenComments,
    };
    const firstRun = await executeWith({
      ...options,
      processedKeys: new Set<string>(),
    });
    const secondRun = await executeWith({
      ...options,
      processedKeys: new Set<string>(),
    });

    expect(firstRun.commentOnTask).toHaveBeenCalledTimes(1);
    expect(secondRun.commentOnTask).not.toHaveBeenCalled();
  });

  it('writes a message once when two runs overlap', async () => {
    const writtenComments = new Map<string, string[]>();
    const commentLock = createInMemoryCommentLock();
    const options = {
      message: companyMessage,
      triageCategory: 'record' as const,
      triageIssueUrl: ownerRecordedTaskUrl,
      recordedTasksFor: recordsCompanyTask,
      writtenComments,
      commentLock,
      commentDelayMilliseconds: 5,
    };
    const [firstRun, secondRun] = await Promise.all([
      executeWith({ ...options, processedKeys: new Set<string>() }),
      executeWith({ ...options, processedKeys: new Set<string>() }),
    ]);

    expect(
      firstRun.commentOnTask.mock.calls.length +
        secondRun.commentOnTask.mock.calls.length,
    ).toBe(1);
  });
});

describe('duplicate comment lookup failure', () => {
  it('does not write a message when the task lookup that guards against duplicates fails', async () => {
    const writtenComments = new Map<string, string[]>();

    await executeWith({
      message: smsMessage,
      triageCategory: 'record',
      triageIssueUrl: originRecordedTaskUrl,
      writtenComments,
      taskLookupError: new Error('lookup failed'),
    }).catch(() => undefined);

    expect(writtenComments.has(originRecordedTaskUrl)).toBe(false);
  });

  it('keeps the run going when a task lookup used for gating fails', async () => {
    const actual = await executeWith({
      message: smsMessage,
      triageCategory: 'record',
      triageIssueUrl: null,
      taskLookupError: new Error('lookup failed'),
    });

    expect(actual.result).toBeDefined();
  });
});

describe('forwarded SMS origin number in task text', () => {
  it('does not record a forwarded SMS on an open task whose body only contains the origin number', async () => {
    const unrelatedTaskUrl = 'https://github.com/example/tasks/issues/103';
    const actual = await executeWith({
      message: smsMessage,
      triageCategory: 'record',
      triageIssueUrl: unrelatedTaskUrl,
      mentionCandidates: [
        { issueUrl: unrelatedTaskUrl, title: 'Unrelated task' },
      ],
      taskTexts: {
        [unrelatedTaskUrl]: {
          issueUrl: unrelatedTaskUrl,
          title: 'Unrelated task',
          body: 'Budget line 191 is pending.',
          inboundWrittenComments: [],
          otherComments: [],
        },
      },
    });

    expect(actual.commentOnTask).not.toHaveBeenCalledWith(
      unrelatedTaskUrl,
      expect.any(String),
    );
  });
});

describe('forwarded SMS sharing a thread with an earlier forwarded SMS', () => {
  it('creates a task for a work-needed forwarded SMS instead of commenting on the thread task', async () => {
    const threadTaskUrl = 'https://github.com/example/tasks/issues/104';
    const actual = await executeWith({
      message: smsMessage,
      triageCategory: 'action',
      triageIssueUrl: null,
      conversationTasks: [
        { issueUrl: threadTaskUrl, title: 'Earlier SMS task' },
      ],
    });

    expect(actual.commentOnTask).not.toHaveBeenCalledWith(
      threadTaskUrl,
      expect.any(String),
    );
    expect(actual.createTask).toHaveBeenCalledTimes(1);
  });
});
