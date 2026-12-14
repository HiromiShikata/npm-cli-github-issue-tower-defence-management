import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { isSkippedInboundMessage } from './inboundMessageSkip';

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
