import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { lacksThreadReplyHeaderInboundMessage } from './inboundThreadReplyHeader';

const messageWith = (
  channel: InboundMessage['channel'],
  threadHeaders: InboundMessage['threadHeaders'],
): InboundMessage => ({
  messageId: 'synthetic-message-940001',
  channel,
  conversationId: 'synthetic-thread-940001',
  senderAddress: 'sender@example.test',
  senderDisplayName: null,
  sentAtIso: '2026-12-22T00:00:00Z',
  subject: 'New message',
  body: 'Synthetic message body',
  labelIds: [],
  isSentByMailbox: false,
  threadHeaders,
});

describe('lacksThreadReplyHeaderInboundMessage', () => {
  it.each([
    {
      name: 'Gmail with no reply header',
      message: messageWith('gmail', 'noReplyHeader'),
      expected: true,
    },
    {
      name: 'Gmail with a reply header',
      message: messageWith('gmail', 'replyHeader'),
      expected: false,
    },
    {
      name: 'Gmail with an unknown header state',
      message: messageWith('gmail', undefined),
      expected: false,
    },
    {
      name: 'chat with no reply header',
      message: messageWith('chat', 'noReplyHeader'),
      expected: false,
    },
  ])('classifies $name', ({ message, expected }) => {
    expect(lacksThreadReplyHeaderInboundMessage(message)).toBe(expected);
  });
});
