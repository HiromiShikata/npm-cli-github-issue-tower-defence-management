import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import * as inboundMessageSkipModule from './inboundMessageSkip';
import { isSkippedInboundMessage } from './inboundMessageSkip';

type InboundSkipReason = 'sentByMailbox' | 'draft' | 'skipLabel';
const inboundMessageSkipReason = (
  inboundMessageSkipModule as typeof inboundMessageSkipModule & {
    inboundMessageSkipReason: (
      message: InboundMessage,
      skipLabelIds: readonly string[],
    ) => InboundSkipReason | null;
  }
).inboundMessageSkipReason;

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
      expected: 'sentByMailbox' as InboundSkipReason,
    },
    {
      name: 'prioritizes draft over a configured skip label',
      message: { ...baseMessage, labelIds: ['DRAFT', 'Label_3'] },
      expected: 'draft' as InboundSkipReason,
    },
    {
      name: 'returns skip label for a message with only a configured skip label',
      message: { ...baseMessage, labelIds: ['Label_3'] },
      expected: 'skipLabel' as InboundSkipReason,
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
