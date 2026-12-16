import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { isCalendarNotificationInboundMessage } from './inboundCalendarNotification';

const baseMessage: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 't1',
  senderAddress: 'someone@example.com',
  sentAtIso: '2026-12-16T00:00:00Z',
  subject: 'Weekly sync',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

describe('isCalendarNotificationInboundMessage', () => {
  it.each([
    {
      name: 'calendar.google.com sender',
      message: {
        ...baseMessage,
        senderAddress: 'notifier@calendar.google.com',
      },
      expected: true,
    },
    {
      name: 'notifications.google.com sender',
      message: {
        ...baseMessage,
        senderAddress: 'notifier@notifications.google.com',
      },
      expected: true,
    },
    ...[
      'Updated invitation: ',
      'New invitation: ',
      'Invitation: ',
      'Canceled event',
      '更新された招待',
      '招待状',
      'キャンセルされた予定',
    ].map((prefix) => ({
      name: `${prefix} subject`,
      message: { ...baseMessage, subject: `${prefix}Weekly sync` },
      expected: true,
    })),
    {
      name: 'normal domain with the full calendar subject',
      message: {
        ...baseMessage,
        subject:
          'Updated invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      },
      expected: true,
    },
    {
      name: 'slack subject with a calendar prefix',
      message: {
        ...baseMessage,
        channel: 'slack' as const,
        subject: 'New invitation: Weekly sync',
      },
      expected: false,
    },
    {
      name: 'chat subject with a calendar prefix',
      message: {
        ...baseMessage,
        channel: 'chat' as const,
        subject: 'New invitation: Weekly sync',
      },
      expected: false,
    },
    {
      name: 'normal message',
      message: baseMessage,
      expected: false,
    },
    {
      name: 'calendar subject without a starting prefix',
      message: {
        ...baseMessage,
        subject: 'Re: Updated invitation: Weekly sync',
      },
      expected: false,
    },
    {
      name: 'invitation subject without a colon',
      message: {
        ...baseMessage,
        subject: 'Invitation for the weekly sync',
      },
      expected: false,
    },
    {
      name: 'sender domain with an extra suffix',
      message: {
        ...baseMessage,
        senderAddress: 'someone@calendar.google.com.example.net',
      },
      expected: false,
    },
  ])('$name is classified as $expected', ({ message, expected }) => {
    expect(isCalendarNotificationInboundMessage(message)).toBe(expected);
  });
});
