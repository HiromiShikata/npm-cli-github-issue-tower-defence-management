import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { isDeliveryFailureInboundMessage } from './inboundDeliveryFailure';

const message = (overrides: Partial<InboundMessage> = {}): InboundMessage => ({
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'thread-1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

describe('isDeliveryFailureInboundMessage', () => {
  test.each([
    {
      name: 'mailer-daemon on Gmail',
      message: message({ senderAddress: 'mailer-daemon@googlemail.com' }),
      expected: true,
    },
    {
      name: 'postmaster with mixed case on Gmail',
      message: message({ senderAddress: 'PostMaster@example.com' }),
      expected: true,
    },
    {
      name: 'ordinary Gmail sender',
      message: message({ senderAddress: 'sender@example.com' }),
      expected: false,
    },
    {
      name: 'tagged mailer-daemon address',
      message: message({ senderAddress: 'mailer-daemon+tag@example.com' }),
      expected: false,
    },
    {
      name: 'mailer-daemon on Slack',
      message: message({
        channel: 'slack',
        senderAddress: 'mailer-daemon@example.com',
      }),
      expected: false,
    },
    {
      name: 'empty sender address',
      message: message({ senderAddress: '' }),
      expected: false,
    },
  ])('$name returns $expected', ({ message, expected }) => {
    expect(isDeliveryFailureInboundMessage(message)).toBe(expected);
  });
});
