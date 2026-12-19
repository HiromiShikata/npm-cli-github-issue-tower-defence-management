import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import {
  directMessageSpaceKeyOf,
  inboundThreadKeyOf,
  spaceNameOfThreadName,
  threadKeyMatchesAnswerKey,
} from './inboundThreadKey';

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

describe('spaceNameOfThreadName', () => {
  it.each([
    {
      name: 'a valid thread name gives its space name',
      threadName: 'spaces/S1/threads/T1',
      expected: 'spaces/S1',
    },
    {
      name: 'a bare thread id gives null',
      threadName: 'T1',
      expected: null,
    },
    {
      name: 'a space name gives null',
      threadName: 'spaces/S1',
      expected: null,
    },
    {
      name: 'a message name gives null',
      threadName: 'spaces/S1/messages/M1',
      expected: null,
    },
  ])('$name', ({ threadName, expected }) => {
    expect(spaceNameOfThreadName(threadName)).toBe(expected);
  });
});

describe('threadKeyMatchesAnswerKey', () => {
  it.each([
    {
      name: 'a direct-message space key matches a thread name in that space',
      answerKey: directMessageSpaceKeyOf('spaces/S1'),
      threadKey: 'spaces/S1/threads/T1',
      expected: true,
    },
    {
      name: 'a thread name does not match a different space key',
      answerKey: directMessageSpaceKeyOf('spaces/S2'),
      threadKey: 'spaces/S1/threads/T1',
      expected: false,
    },
    {
      name: 'equal thread names match',
      answerKey: 'spaces/S1/threads/T1',
      threadKey: 'spaces/S1/threads/T1',
      expected: true,
    },
    {
      name: 'a thread name in another thread of a threaded space does not match',
      answerKey: 'spaces/S1/threads/T2',
      threadKey: 'spaces/S1/threads/T1',
      expected: false,
    },
  ])('$name', ({ answerKey, threadKey, expected }) => {
    expect(threadKeyMatchesAnswerKey(answerKey, threadKey)).toBe(expected);
  });
});
