import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { inboundThreadKeyOf } from './inboundThreadKey';

const chatMessage = (overrides: Partial<InboundMessage>): InboundMessage => ({
  messageId: 'spaces/x/messages/m',
  channel: 'chat',
  conversationId: 'spaces/x/threads/t',
  senderAddress: 'users/2',
  senderDisplayName: null,
  sentAtIso: '2026-12-18T10:00:00Z',
  subject: '',
  body: 'hello',
  labelIds: [],
  isSentByMailbox: false,
  ...overrides,
});

const directMessage = (spaceName: string, threadName: string): InboundMessage =>
  chatMessage({
    conversationId: threadName,
    directMessageSpaceName: spaceName,
  });

const threadedMessage = (spaceName: string, threadName: string) =>
  chatMessage({ conversationId: threadName, messageId: `${spaceName}/m` });

describe('inboundThreadKeyOf', () => {
  it.each([
    {
      name: 'two direct messages in different threads of one space share a key',
      left: directMessage('spaces/D1', 'spaces/D1/threads/A'),
      right: directMessage('spaces/D1', 'spaces/D1/threads/B'),
      sameKey: true,
    },
    {
      name: 'direct messages in two different spaces get different keys',
      left: directMessage('spaces/D1', 'spaces/D1/threads/A'),
      right: directMessage('spaces/D2', 'spaces/D2/threads/A'),
      sameKey: false,
    },
    {
      name: 'two threaded messages in different threads of one space get different keys',
      left: threadedMessage('spaces/S1', 'spaces/S1/threads/A'),
      right: threadedMessage('spaces/S1', 'spaces/S1/threads/B'),
      sameKey: false,
    },
  ])('$name', ({ left, right, sameKey }) => {
    expect(inboundThreadKeyOf(left) === inboundThreadKeyOf(right)).toBe(
      sameKey,
    );
  });

  it.each([
    {
      name: 'a direct message key differs from its conversationId',
      message: directMessage('spaces/D1', 'spaces/D1/threads/A'),
      keyIsConversationId: false,
    },
    {
      name: 'a threaded message key is its conversationId',
      message: threadedMessage('spaces/S1', 'spaces/S1/threads/A'),
      keyIsConversationId: true,
    },
  ])('$name', ({ message, keyIsConversationId }) => {
    expect(inboundThreadKeyOf(message) === message.conversationId).toBe(
      keyIsConversationId,
    );
  });
});
