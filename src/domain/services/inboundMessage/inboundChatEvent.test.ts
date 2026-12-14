import { chatMessageEventToInboundMessage } from './inboundChatEvent';

describe('chatMessageEventToInboundMessage', () => {
  it.each([
    {
      name: 'ignores another event type',
      ceType: 'other.event',
      data: {},
      expected: null,
    },
    {
      name: 'ignores an event without message',
      ceType: 'google.workspace.chat.message.v1.created',
      data: {},
      expected: null,
    },
    {
      name: 'converts a threaded message',
      ceType: 'google.workspace.chat.message.v1.created',
      data: {
        message: {
          name: 'spaces/s/messages/m1',
          thread: { name: 'spaces/s/threads/t1' },
          sender: { name: 'users/2' },
          createTime: '2026-12-13T00:00:00Z',
          text: 'hello',
        },
      },
      expected: {
        messageId: 'spaces/s/messages/m1',
        channel: 'chat',
        conversationId: 'spaces/s/threads/t1',
        senderAddress: 'users/2',
        senderDisplayName: null,
        sentAtIso: '2026-12-13T00:00:00Z',
        subject: '',
        body: 'hello',
        labelIds: [],
        isSentByMailbox: false,
      },
    },
    {
      name: 'uses message name for missing thread and detects mailbox sender',
      ceType: 'google.workspace.chat.message.v1.created',
      data: {
        message: {
          name: 'spaces/s/messages/m2',
          sender: { name: 'users/1' },
          createTime: '2026-12-13T00:00:00Z',
          text: 'self',
        },
      },
      expected: {
        messageId: 'spaces/s/messages/m2',
        channel: 'chat',
        conversationId: 'spaces/s/messages/m2',
        senderAddress: 'users/1',
        senderDisplayName: null,
        sentAtIso: '2026-12-13T00:00:00Z',
        subject: '',
        body: 'self',
        labelIds: [],
        isSentByMailbox: true,
      },
    },
  ])('$name', ({ ceType, data, expected }) => {
    expect(
      chatMessageEventToInboundMessage({ ceType, data }, 'users/1'),
    ).toEqual(expected);
  });

  it('maps a non-empty sender display name from the event payload', () => {
    const result = chatMessageEventToInboundMessage(
      {
        ceType: 'google.workspace.chat.message.v1.created',
        data: {
          message: {
            name: 'spaces/s/messages/m3',
            sender: { name: 'users/3', displayName: '山田 太郎' },
            createTime: '2026-12-13T00:00:00Z',
            text: 'hello',
          },
        },
      },
      'users/1',
    );
    expect(result?.senderDisplayName).toBe('山田 太郎');
    expect(result?.senderAddress).toBe('users/3');
  });
});
