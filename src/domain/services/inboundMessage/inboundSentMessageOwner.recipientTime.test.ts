import type { SentMessage } from './inboundSentMessageOwner';
import { isSentMessageRecordedByRecipientAndTime } from './inboundSentMessageOwner';

const sentMessage: SentMessage = {
  sentMessageId: 'sent-message-1',
  sentAtIso: '2026-12-24T07:18:51.000Z',
  recipientAddresses: ['recipient@example.com', 'second@example.net'],
};

describe('isSentMessageRecordedByRecipientAndTime', () => {
  it.each([
    {
      name: 'rejects a one-second time difference',
      text: 'recipient@example.com 2026-12-24T07:18:52Z',
      expected: false,
    },
    {
      name: 'rejects a different address',
      text: 'other@example.com 2026-12-24T07:18:51Z',
      expected: false,
    },
    {
      name: 'rejects a time without a recipient address',
      text: '2026-12-24T07:18:51Z',
      expected: false,
    },
    {
      name: 'matches an address case-insensitively',
      text: 'RECIPIENT@EXAMPLE.COM 2026-12-24T07:18:51Z',
      expected: true,
    },
    {
      name: 'rejects an address used as a longer address prefix',
      text: 'xrecipient@example.com 2026-12-24T07:18:51Z',
      expected: false,
    },
    {
      name: 'rejects an address used as a longer address suffix',
      text: 'recipient@example.com.au 2026-12-24T07:18:51Z',
      expected: false,
    },
    {
      name: 'matches any one of several recipients',
      text: 'second@example.net 2026-12-24T07:18:51Z',
      expected: true,
    },
  ])('$name', ({ text, expected }) => {
    expect(isSentMessageRecordedByRecipientAndTime(text, sentMessage)).toBe(
      expected,
    );
  });
});
