import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  inboundMessageSkipReason,
  isSkippedInboundMessage,
} from './inboundMessageSkip';

type InboundSkipReason =
  | 'sentByMailbox'
  | 'draft'
  | 'skipLabel'
  | 'forwardingDeliveryFailure';

const baseMessage: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 't1',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

describe('inboundMessageSkipReason', () => {
  const cases = [
    {
      name: 'prioritizes sent by mailbox over draft and skip label',
      message: {
        ...baseMessage,
        isSentByMailbox: true,
        labelIds: ['DRAFT', 'Label_3'],
      },
      expected: 'sentByMailbox',
    },
    {
      name: 'prioritizes draft over a configured skip label',
      message: { ...baseMessage, labelIds: ['DRAFT', 'Label_3'] },
      expected: 'draft',
    },
    {
      name: 'returns skip label for a message with only a configured skip label',
      message: { ...baseMessage, labelIds: ['Label_3'] },
      expected: 'skipLabel',
    },
    {
      name: 'returns forwarding delivery failure for a forwarding bounce',
      message: {
        ...baseMessage,
        senderAddress: 'mailer-daemon@example.com',
        toAddresses: ['forward+caf_=synthetic@example.com'],
      },
      expected: 'forwardingDeliveryFailure',
    },
    {
      name: 'returns null for a delivery failure to an external recipient',
      message: {
        ...baseMessage,
        senderAddress: 'mailer-daemon@example.com',
        toAddresses: ['recipient@example.org'],
      },
      expected: null,
    },
    {
      name: 'prioritizes draft over forwarding delivery failure',
      message: {
        ...baseMessage,
        senderAddress: 'mailer-daemon@example.com',
        labelIds: ['DRAFT'],
        toAddresses: ['forward+caf_=synthetic@example.com'],
      },
      expected: 'draft',
    },
    {
      name: 'prioritizes skip label over forwarding delivery failure',
      message: {
        ...baseMessage,
        senderAddress: 'mailer-daemon@example.com',
        labelIds: ['Label_3'],
        toAddresses: ['forward+caf_=synthetic@example.com'],
      },
      expected: 'skipLabel',
    },
    {
      name: 'prioritizes sent by mailbox over forwarding delivery failure',
      message: {
        ...baseMessage,
        senderAddress: 'mailer-daemon@example.com',
        isSentByMailbox: true,
        toAddresses: ['forward+caf_=synthetic@example.com'],
      },
      expected: 'sentByMailbox',
    },
    {
      name: 'returns null for a message with no skip reason',
      message: baseMessage,
      expected: null,
    },
  ] satisfies {
    name: string;
    message: InboundMessage;
    expected: InboundSkipReason | null;
  }[];
  it.each(cases)('$name', ({ message, expected }) => {
    expect(inboundMessageSkipReason(message, ['Label_3'])).toBe(expected);
  });
});

describe('isSkippedInboundMessage', () => {
  const skipLabelIds = ['Label_2', 'Label_3'];
  it.each([
    {
      name: 'plain message is not skipped',
      message: baseMessage,
      expected: false,
    },
    {
      name: 'sent message is skipped',
      message: { ...baseMessage, isSentByMailbox: true },
      expected: true,
    },
    {
      name: 'message with a skip label is skipped',
      message: { ...baseMessage, labelIds: ['INBOX', 'Label_3'] },
      expected: true,
    },
    {
      name: 'message with only unrelated labels is not skipped',
      message: { ...baseMessage, labelIds: ['INBOX', 'Label_9'] },
      expected: false,
    },
    {
      name: 'draft message is skipped',
      message: { ...baseMessage, labelIds: ['DRAFT'] },
      expected: true,
    },
    {
      name: 'inbox message is not skipped',
      message: { ...baseMessage, labelIds: ['INBOX'] },
      expected: false,
    },
  ])('$name', ({ message, expected }) => {
    expect(isSkippedInboundMessage(message, skipLabelIds)).toBe(expected);
  });
});
