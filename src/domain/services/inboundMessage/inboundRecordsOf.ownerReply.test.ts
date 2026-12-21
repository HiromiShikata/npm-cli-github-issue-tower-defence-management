import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { InboundWakePending } from '../../entities/inboundMessage/InboundTriageRecord';
import type { InboundMessageOutcome } from '../../usecases/ProcessInboundMessagesUseCase';
import { inboundMessageKeyOf } from './inboundTaskComment';
import {
  inboundTriageRecordsOf,
  inboundWakePendingOf,
} from './inboundRecordsOf';

const RECORDED_AT_ISO = '2026-12-18T01:05:00Z';
const OWNER_HELD_ISSUE_URL = 'https://github.com/o/r/issues/1';
const OWNER_REPLY_TASK_URL = 'https://github.com/o/r/issues/9';

const message: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'thread-m1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-18T01:02:03Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
};

const routedOutcomeOf = (
  createdOwnerReplyTask: boolean,
): InboundMessageOutcome => ({
  messageKey: inboundMessageKeyOf(message),
  outcome: 'ownerReplyTaskRouted',
  issueUrl: OWNER_HELD_ISSUE_URL,
  ownerReplyIssueUrl: OWNER_REPLY_TASK_URL,
  createdOwnerReplyTask,
});

const ownerReplyWakePending: InboundWakePending = {
  issueUrl: OWNER_REPLY_TASK_URL,
  reason: 'ownerReplyTaskRouted',
  messageSource: { channel: 'gmail', messageId: 'm1' },
  recordedAtIso: RECORDED_AT_ISO,
};

describe('owner reply routing in the recorded outcome', () => {
  it('queues the wake for an existing owner reply task, never for the owner-held issue', () => {
    expect(
      inboundWakePendingOf({
        outcomes: [routedOutcomeOf(false)],
        messages: [message],
        recordedAtIso: RECORDED_AT_ISO,
      }),
    ).toEqual([ownerReplyWakePending]);
  });

  it('queues no wake for the owner reply task that the ingest itself created', () => {
    const cases: {
      createdOwnerReplyTask: boolean;
      expected: InboundWakePending[];
    }[] = [
      { createdOwnerReplyTask: true, expected: [] },
      { createdOwnerReplyTask: false, expected: [ownerReplyWakePending] },
    ];
    for (const testCase of cases) {
      expect({
        createdOwnerReplyTask: testCase.createdOwnerReplyTask,
        wakePending: inboundWakePendingOf({
          outcomes: [routedOutcomeOf(testCase.createdOwnerReplyTask)],
          messages: [message],
          recordedAtIso: RECORDED_AT_ISO,
        }),
      }).toEqual({
        createdOwnerReplyTask: testCase.createdOwnerReplyTask,
        wakePending: testCase.expected,
      });
    }
  });

  it('keeps the wake entries of every other outcome unchanged', () => {
    const messageKey = inboundMessageKeyOf(message);
    const issueUrl = 'https://github.com/o/r/issues/3';
    const messageSource = { channel: 'gmail', messageId: 'm1' } as const;
    const cases: {
      outcome: InboundMessageOutcome;
      expected: InboundWakePending[];
    }[] = [
      {
        outcome: { messageKey, outcome: 'actionOnExistingTask', issueUrl },
        expected: [
          {
            issueUrl,
            reason: 'actionOnExistingTask',
            messageSource,
            recordedAtIso: RECORDED_AT_ISO,
          },
        ],
      },
      {
        outcome: {
          messageKey,
          outcome: 'threadMatchedWoken',
          issueUrl,
          createdTask: false,
        },
        expected: [
          {
            issueUrl,
            reason: 'threadMatchedWoken',
            messageSource,
            recordedAtIso: RECORDED_AT_ISO,
          },
        ],
      },
      {
        outcome: { messageKey, outcome: 'taskCreated', issueUrl },
        expected: [],
      },
      {
        outcome: { messageKey, outcome: 'recorded', issueUrl },
        expected: [],
      },
      {
        outcome: {
          messageKey,
          outcome: 'threadMatchedNotWoken',
          issueUrl,
          category: 'record',
        },
        expected: [],
      },
      { outcome: { messageKey, outcome: 'ignored' }, expected: [] },
    ];
    for (const testCase of cases) {
      expect({
        outcome: testCase.outcome.outcome,
        wakePending: inboundWakePendingOf({
          outcomes: [testCase.outcome],
          messages: [message],
          recordedAtIso: RECORDED_AT_ISO,
        }),
      }).toEqual({
        outcome: testCase.outcome.outcome,
        wakePending: testCase.expected,
      });
    }
  });

  it('records the message as an action on the owner reply task', () => {
    expect(
      inboundTriageRecordsOf({
        outcomes: [routedOutcomeOf(true)],
        messages: [message],
        recordedAtIso: RECORDED_AT_ISO,
      }).map((record) => ({
        category: record.category,
        issueUrl: record.issueUrl,
      })),
    ).toEqual([{ category: 'action', issueUrl: OWNER_REPLY_TASK_URL }]);
  });
});
