import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  isDeliveryFailureInboundMessage,
  isForwardingDeliveryFailureInboundMessage,
} from './inboundDeliveryFailure';
import * as inboundDeliveryFailure from './inboundDeliveryFailure';

const hasOriginalMessageIdOfDeliveryFailure = (
  value: typeof inboundDeliveryFailure,
): value is typeof inboundDeliveryFailure & {
  originalMessageIdOfDeliveryFailure: (body: string) => string | null;
} => 'originalMessageIdOfDeliveryFailure' in value;

if (!hasOriginalMessageIdOfDeliveryFailure(inboundDeliveryFailure)) {
  throw new Error('originalMessageIdOfDeliveryFailure is not exported');
}

const originalMessageIdOfDeliveryFailure =
  inboundDeliveryFailure.originalMessageIdOfDeliveryFailure;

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

describe('isForwardingDeliveryFailureInboundMessage', () => {
  it.each([
    {
      name: 'matches a Gmail bounce addressed to a forwarding address',
      message: message({
        senderAddress: 'mailer-daemon@example.com',
        toAddresses: ['forward+caf_=synthetic@example.com'],
      }),
      expected: true,
    },
    {
      name: 'does not match a Gmail bounce addressed to an external recipient',
      message: message({
        senderAddress: 'postmaster@example.com',
        toAddresses: ['recipient@example.org'],
      }),
      expected: false,
    },
    {
      name: 'does not match a non-bounce sender to a forwarding address',
      message: message({
        senderAddress: 'sender@example.com',
        toAddresses: ['forward+caf_=synthetic@example.com'],
      }),
      expected: false,
    },
    {
      name: 'does not match a bounce without To addresses',
      message: message({ senderAddress: 'mailer-daemon@example.com' }),
      expected: false,
    },
    {
      name: 'does not match the marker only in the domain part',
      message: message({
        senderAddress: 'mailer-daemon@example.com',
        toAddresses: ['forward@example+caf_=synthetic.com'],
      }),
      expected: false,
    },
    {
      name: 'does not match a non-Gmail bounce',
      message: message({
        channel: 'slack',
        senderAddress: 'mailer-daemon@example.com',
        toAddresses: ['forward+caf_=synthetic@example.com'],
      }),
      expected: false,
    },
  ])('$name', ({ message, expected }) => {
    expect(isForwardingDeliveryFailureInboundMessage(message)).toBe(expected);
  });
});

describe('originalMessageIdOfDeliveryFailure', () => {
  test.each([
    {
      name: 'extracts an RFC Message-ID and removes angle brackets',
      body: 'Message-ID: <a1@example.com>',
      expected: 'a1@example.com',
    },
    {
      name: 'matches the header name case-insensitively',
      body: 'message-id: <a1@example.com>',
      expected: 'a1@example.com',
    },
    {
      name: 'returns null when no Message-ID line exists',
      body: 'Delivery failed without the original header',
      expected: null,
    },
    {
      name: 'returns null for empty angle brackets',
      body: 'Message-ID: <>',
      expected: null,
    },
    {
      name: 'accepts a dotted local part and subdomain',
      body: 'Message-ID: <a.b+c=d@mail.example.com>',
      expected: 'a.b+c=d@mail.example.com',
    },
    {
      name: 'rejects whitespace in a Message-ID token',
      body: 'Message-ID: <a b@example.com>',
      expected: null,
    },
    {
      name: 'rejects search operators in a Message-ID token',
      body: 'Message-ID: <x OR from:y@example.com>',
      expected: null,
    },
    {
      name: 'rejects parentheses in a Message-ID token',
      body: 'Message-ID: <(a)@example.com>',
      expected: null,
    },
    {
      name: 'rejects a token without an at sign',
      body: 'Message-ID: <no-at-sign>',
      expected: null,
    },
  ])('$name', ({ body, expected }) => {
    expect(originalMessageIdOfDeliveryFailure(body)).toBe(expected);
  });
});
