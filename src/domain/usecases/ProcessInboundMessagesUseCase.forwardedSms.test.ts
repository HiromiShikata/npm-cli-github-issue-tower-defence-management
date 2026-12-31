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
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type {
  InboundTaskRepository,
  InboundTaskSearchScope,
} from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { inboundCounterpartyKeyRulesTestFixture } from '../services/inboundMessage/inboundCounterpartyKeyRules.testFixture';
import { gmailMessageToInboundMessage } from '../services/inboundMessage/inboundGmailMessage';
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
const projectSearchScope: InboundTaskSearchScope = {
  taskRepository: project.taskRepository,
  projectUrl: project.projectUrl,
};
const ownMailboxDomains = ['own-mailbox.example'];
const OWNER_FORWARDING_ADDRESS = 'owner-placeholder@gmail.com';

const smsMessage: InboundMessage = gmailMessageToInboundMessage({
  id: 'sms-message-0001',
  threadId: 'sms-thread-0001',
  internalDate: '1798710768000',
  labelIds: ['INBOX'],
  payload: {
    headers: [
      { name: 'From', value: OWNER_FORWARDING_ADDRESS },
      { name: 'Subject', value: 'SMS from 191' },
    ],
    mimeType: 'text/plain',
    body: {
      data: Buffer.from(
        'From: 191\n\nCarrier notice: the daily data allowance is used up.',
        'utf8',
      ).toString('base64url'),
    },
  },
});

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

const unrelatedTaskUrl = 'https://github.com/example/tasks/issues/101';
const unrelatedTask: CounterpartyRecordTask = {
  issueUrl: unrelatedTaskUrl,
  title: 'Unrelated booking task',
  recordedCounterpartyKeys: [
    {
      key: { kind: 'emailAddress', value: OWNER_FORWARDING_ADDRESS },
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

const executeWith = async (options: {
  message: InboundMessage;
  triageCategory: 'action' | 'record';
  triageIssueUrl: string | null;
  recordedTask?: CounterpartyRecordTask;
  recordedTaskMatches?: (keys: CounterpartyKey[]) => boolean;
  taskTexts?: Record<string, InboundTaskText>;
  writtenComments?: Map<string, string[]>;
  processedKeys?: Set<string>;
}) => {
  const matches =
    options.recordedTaskMatches ??
    ((keys: CounterpartyKey[]) => keys.some(isOwnerAddressKey));
  const recordedTask = options.recordedTask ?? unrelatedTask;
  const searchCounterparty = jest.fn(
    async (
      _scope: InboundTaskSearchScope,
      keys: CounterpartyKey[],
    ): Promise<CounterpartyRecordTask[]> =>
      matches(keys) ? [recordedTask] : [],
  );
  const writtenComments =
    options.writtenComments ?? new Map<string, string[]>();
  const commentOnTask = jest.fn(async (issueUrl: string, body: string) => {
    writtenComments.set(issueUrl, [
      ...(writtenComments.get(issueUrl) ?? []),
      body,
    ]);
  });
  const searchMentioning = jest.fn(
    async (
      _scope: InboundTaskSearchScope,
      _terms: string | string[],
    ): Promise<CandidateTask[]> => [],
  );
  const createTask = jest.fn(async () => createdTask);
  const findTaskTextByIssueUrl = jest.fn(
    async (issueUrl: string): Promise<InboundTaskText | null> => {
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
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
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
  const result = await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository: {
      runTriage: triageRun,
    } satisfies InboundTriageRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    sentMessagesOfThread: jest.fn(async () => []),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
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

describe('forwarded SMS counterparty', () => {
  it('does not search open tasks by the forwarding address or the SMS origin', async () => {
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
    expect(searchedTerms.some((term) => String(term).includes('191'))).toBe(
      false,
    );
    expect(
      actual.searchCounterparty.mock.calls
        .flatMap(([, keys]) => keys)
        .some(isOwnerAddressKey),
    ).toBe(false);
  });

  it('does not record an SMS on a task that only holds the owner address', async () => {
    const actual = await executeWith({
      message: smsMessage,
      triageCategory: 'record',
      triageIssueUrl: unrelatedTaskUrl,
    });

    expect(actual.commentOnTask).not.toHaveBeenCalledWith(
      unrelatedTaskUrl,
      expect.any(String),
    );
  });

  it('creates a task for an SMS judged to need work instead of commenting on an unrelated task', async () => {
    const actual = await executeWith({
      message: smsMessage,
      triageCategory: 'action',
      triageIssueUrl: null,
    });

    expect(actual.commentOnTask).not.toHaveBeenCalled();
    expect(actual.createTask).toHaveBeenCalledTimes(1);
  });
});

describe('duplicate comment guard', () => {
  const companyRecordedTask: CounterpartyRecordTask = {
    issueUrl: unrelatedTaskUrl,
    title: 'Company task',
    recordedCounterpartyKeys: [
      {
        key: { kind: 'emailAddress', value: 'sender@company.example' },
        recordedAtIso: '2026-12-24T07:00:00Z',
      },
    ],
    replies: [],
  };

  it('does not write a message again when the task already holds its comment', async () => {
    const writtenComments = new Map<string, string[]>([
      [unrelatedTaskUrl, [inboundTaskCommentHeaderOf(companyMessage)]],
    ]);
    const actual = await executeWith({
      message: companyMessage,
      triageCategory: 'record',
      triageIssueUrl: unrelatedTaskUrl,
      recordedTask: companyRecordedTask,
      recordedTaskMatches: () => true,
      writtenComments,
    });

    expect(actual.commentOnTask).not.toHaveBeenCalled();
  });

  it('writes a message once across two runs when the processed mark did not persist', async () => {
    const writtenComments = new Map<string, string[]>();
    const options = {
      message: companyMessage,
      triageCategory: 'record' as const,
      triageIssueUrl: unrelatedTaskUrl,
      recordedTask: companyRecordedTask,
      recordedTaskMatches: () => true,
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
});
