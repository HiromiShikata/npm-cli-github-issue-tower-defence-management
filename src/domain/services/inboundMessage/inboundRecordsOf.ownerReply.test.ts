import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { InboundMessageOutcome } from '../../usecases/ProcessInboundMessagesUseCase';
import {
  inboundTriageRecordsOf,
  inboundWakePendingOf,
} from './inboundRecordsOf';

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

const routed: InboundMessageOutcome = {
  messageKey: 'gmail:m1',
  outcome: 'ownerReplyTaskRouted',
  issueUrl: 'https://github.com/o/r/issues/1',
  ownerReplyIssueUrl: 'https://github.com/o/r/issues/9',
  createdOwnerReplyTask: false,
};

describe('owner reply routing in the recorded outcome', () => {
  it('queues the wake only for the owner reply task, never for the owner-held issue', () => {
    expect(
      inboundWakePendingOf({
        outcomes: [routed],
        messages: [message],
        recordedAtIso: '2026-12-18T01:05:00Z',
      }),
    ).toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/9',
        reason: 'ownerReplyTaskRouted',
        messageSource: {
          channel: 'gmail',
          messageId: 'm1',
          sentAtIso: '2026-12-18T01:02:03Z',
        },
        recordedAtIso: '2026-12-18T01:05:00Z',
      },
    ]);
  });

  it('records the message as an action on the owner reply task', () => {
    expect(
      inboundTriageRecordsOf({
        outcomes: [routed],
        messages: [message],
        recordedAtIso: '2026-12-18T01:05:00Z',
      }).map((record) => ({
        category: record.category,
        issueUrl: record.issueUrl,
      })),
    ).toEqual([
      { category: 'action', issueUrl: 'https://github.com/o/r/issues/9' },
    ]);
  });

  it('queues no wake for the owner reply task that the ingest created, and queues it for an existing one', () => {
    const ownerReplyRoutedOf = (
      messageId: string,
      createdOwnerReplyTask: boolean,
    ): InboundMessageOutcome => ({
      messageKey: `gmail:${messageId}`,
      outcome: 'ownerReplyTaskRouted',
      issueUrl: 'https://github.com/o/r/issues/1',
      ownerReplyIssueUrl: 'https://github.com/o/r/issues/9',
      createdOwnerReplyTask,
    });
    const cases: {
      name: string;
      outcomes: InboundMessageOutcome[];
      messages: InboundMessage[];
      expected: ReturnType<typeof inboundWakePendingOf>;
    }[] = [
      {
        name: 'a new owner reply task gets no wake entry',
        outcomes: [ownerReplyRoutedOf('m1', true)],
        messages: [message],
        expected: [],
      },
      {
        name: 'an existing owner reply task gets a wake entry',
        outcomes: [ownerReplyRoutedOf('m1', false)],
        messages: [message],
        expected: [
          {
            issueUrl: 'https://github.com/o/r/issues/9',
            reason: 'ownerReplyTaskRouted',
            messageSource: {
              channel: 'gmail',
              messageId: 'm1',
              sentAtIso: '2026-12-18T01:02:03Z',
            },
            recordedAtIso: '2026-12-18T01:05:00Z',
          },
        ],
      },
      {
        name: 'a later message of the same run reusing the task the run created gets no wake entry',
        outcomes: [
          ownerReplyRoutedOf('m1', true),
          ownerReplyRoutedOf('m2', false),
        ],
        messages: [message, { ...message, messageId: 'm2' }],
        expected: [],
      },
    ];
    for (const testCase of cases) {
      expect({
        name: testCase.name,
        wakePending: inboundWakePendingOf({
          outcomes: testCase.outcomes,
          messages: testCase.messages,
          recordedAtIso: '2026-12-18T01:05:00Z',
        }),
      }).toEqual({ name: testCase.name, wakePending: testCase.expected });
    }
  });

  it('queues a wake for a later delivery that records on the reply task an earlier delivery created', () => {
    const earlierDelivery = inboundWakePendingOf({
      outcomes: [
        {
          messageKey: 'gmail:m1',
          outcome: 'ownerReplyTaskRouted',
          issueUrl: 'https://github.com/o/r/issues/1',
          ownerReplyIssueUrl: 'https://github.com/o/r/issues/9',
          createdOwnerReplyTask: true,
        },
      ],
      messages: [message],
      recordedAtIso: '2026-12-18T01:05:00Z',
    });
    const laterDelivery = inboundWakePendingOf({
      outcomes: [
        {
          messageKey: 'gmail:m2',
          outcome: 'ownerReplyTaskRouted',
          issueUrl: 'https://github.com/o/r/issues/1',
          ownerReplyIssueUrl: 'https://github.com/o/r/issues/9',
          createdOwnerReplyTask: false,
        },
      ],
      messages: [{ ...message, messageId: 'm2' }],
      recordedAtIso: '2026-12-18T02:05:00Z',
    });
    expect({ earlierDelivery, laterDelivery }).toEqual({
      earlierDelivery: [],
      laterDelivery: [
        {
          issueUrl: 'https://github.com/o/r/issues/9',
          reason: 'ownerReplyTaskRouted',
          messageSource: {
            channel: 'gmail',
            messageId: 'm2',
            sentAtIso: '2026-12-18T01:02:03Z',
          },
          recordedAtIso: '2026-12-18T02:05:00Z',
        },
      ],
    });
  });
});
