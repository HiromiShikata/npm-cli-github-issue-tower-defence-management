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
  createdOwnerReplyTask: true,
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
        messageSource: { channel: 'gmail', messageId: 'm1' },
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
});
