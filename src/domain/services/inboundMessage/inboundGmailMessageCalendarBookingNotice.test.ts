import { isCalendarNotificationInboundMessage } from './inboundCalendarNotification';
import { gmailMessageToInboundMessage } from './inboundGmailMessage';
import { inboundMessageSkipReason } from './inboundMessageSkip';

describe('Google Calendar booking notices', () => {
  it.each([
    {
      name: 'booking confirmation',
      subject:
        '予約が完了しました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
    },
    {
      name: 'booking cancellation',
      subject:
        '予約をキャンセルしました: Weekly sync (Booker Name) - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Mailbox Owner)',
    },
  ])('$name reaches inbound triage', ({ subject }) => {
    const inboundMessage = gmailMessageToInboundMessage({
      id: 'calendar-booking',
      threadId: 'calendar-booking-thread',
      internalDate: '1734048000000',
      labelIds: ['SENT', 'INBOX'],
      payload: {
        headers: [
          { name: 'From', value: 'Mailbox <mailbox@example.com>' },
          {
            name: 'Sender',
            value: 'Google Calendar <calendar-notification@google.com>',
          },
          { name: 'Reply-To', value: 'mailbox@example.com' },
          {
            name: 'To',
            value: 'mailbox@example.com, booker@example.com',
          },
          { name: 'Subject', value: subject },
          { name: 'Message-ID', value: '<calendar-booking@google.com>' },
        ],
      },
    });

    expect(inboundMessage.isSentByMailbox).toBe(false);
    expect(inboundMessageSkipReason(inboundMessage, [])).not.toBe(
      'sentByMailbox',
    );
    expect(isCalendarNotificationInboundMessage(inboundMessage)).toBe(false);
  });
});
