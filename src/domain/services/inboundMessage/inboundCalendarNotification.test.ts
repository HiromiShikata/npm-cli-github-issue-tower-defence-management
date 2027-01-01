import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { isCalendarNotificationInboundMessage } from './inboundCalendarNotification';
import { calendarDeclineToInboundMessage } from './inboundCalendarDecline';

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
  it('keeps a subject-only RSVP reply excluded without a decline header', () => {
    expect(
      isCalendarNotificationInboundMessage({
        ...baseMessage,
        senderAddress: 'guest@example.com',
        subject:
          'Declined: Sample meeting @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
      }),
    ).toBe(true);
  });

  it('does not exclude the configured target decline direct-action message', () => {
    const message = calendarDeclineToInboundMessage(
      {
        eventId: 'event-id-1',
        eventSummary: 'Sample meeting',
        startDateTimeIso: '2027-01-20T18:00:00.000Z',
        attendeeEmail: 'guest@example.com',
        attendeeDisplayName: 'Guest',
        attendeeComment: null,
        calendarId: 'calendar-id@example.com',
      },
      '2026-12-31T00:00:00Z',
      'gmail-message-1',
    );
    expect(isCalendarNotificationInboundMessage(message)).toBe(false);
  });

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
    {
      name: 'Updated invitation subject from a normal sender',
      message: { ...baseMessage, subject: 'Updated invitation: Weekly sync' },
      expected: false,
    },
    {
      name: 'New invitation subject from a normal sender',
      message: { ...baseMessage, subject: 'New invitation: Weekly sync' },
      expected: false,
    },
    {
      name: 'Invitation subject from a normal sender',
      message: { ...baseMessage, subject: 'Invitation: Weekly sync' },
      expected: false,
    },
    {
      name: 'Invitation subject from the calendar notification sender',
      message: {
        ...baseMessage,
        senderAddress: 'notifier@calendar.google.com',
        subject: 'Invitation: Weekly sync',
      },
      expected: true,
    },
    {
      name: 'Updated invitation subject from the calendar notification sender',
      message: {
        ...baseMessage,
        senderAddress: 'notifier@calendar.google.com',
        subject: 'Updated invitation: Weekly sync',
      },
      expected: true,
    },
    {
      name: 'New invitation subject from the calendar notification sender',
      message: {
        ...baseMessage,
        senderAddress: 'notifier@calendar.google.com',
        subject: 'New invitation: Weekly sync',
      },
      expected: true,
    },
    {
      name: 'Canceled event subject from a normal sender',
      message: { ...baseMessage, subject: 'Canceled eventWeekly sync' },
      expected: false,
    },
    {
      name: '更新された招待 subject from a normal sender',
      message: { ...baseMessage, subject: '更新された招待Weekly sync' },
      expected: false,
    },
    {
      name: '招待状 subject from a normal sender',
      message: { ...baseMessage, subject: '招待状Weekly sync' },
      expected: false,
    },
    {
      name: 'キャンセルされた予定 subject from a normal sender',
      message: { ...baseMessage, subject: 'キャンセルされた予定Weekly sync' },
      expected: false,
    },
    {
      name: 'Canceled event subject from the calendar notification sender',
      message: {
        ...baseMessage,
        senderAddress: 'notifier@calendar.google.com',
        subject: 'Canceled eventWeekly sync',
      },
      expected: true,
    },
    {
      name: '更新された招待 subject from the calendar notification sender',
      message: {
        ...baseMessage,
        senderAddress: 'notifier@calendar.google.com',
        subject: '更新された招待Weekly sync',
      },
      expected: true,
    },
    {
      name: '招待状 subject from the calendar notification sender',
      message: {
        ...baseMessage,
        senderAddress: 'notifier@calendar.google.com',
        subject: '招待状Weekly sync',
      },
      expected: true,
    },
    {
      name: 'キャンセルされた予定 subject from the calendar notification sender',
      message: {
        ...baseMessage,
        senderAddress: 'notifier@calendar.google.com',
        subject: 'キャンセルされた予定Weekly sync',
      },
      expected: true,
    },
    {
      name: 'normal domain with the full calendar subject is excluded regardless of sender',
      message: {
        ...baseMessage,
        subject:
          'Updated invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      },
      expected: true,
    },
    {
      name: 'non-calendar sender invitation whose body asks for a reply is excluded regardless of sender',
      message: {
        ...baseMessage,
        senderAddress: 'organizer@example.com',
        subject:
          'Invitation: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
        body: 'Please reply to confirm whether you can attend.',
      },
      expected: true,
    },
    {
      name: 'production invitation subject from a normal sender',
      message: {
        ...baseMessage,
        senderAddress: 'organizer@example.com',
        subject:
          'Invitation: Weekly team sync @ Weekly from 3:30pm to 4pm on weekdays from Mon 4 Jan 2027 to Wed 31 Mar 2027 (GMT+9) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: 'updated invitation subject from a normal sender with an event structure',
      message: {
        ...baseMessage,
        subject:
          'Updated invitation: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: 'new invitation subject from a normal sender with a negative offset',
      message: {
        ...baseMessage,
        subject:
          'New invitation: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT-8) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: 'canceled event subject from a normal sender with a minute offset',
      message: {
        ...baseMessage,
        subject:
          'Canceled event: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+5:30) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: 'British canceled event subject from a normal sender with an event structure',
      message: {
        ...baseMessage,
        senderAddress: 'organizer@example.com',
        subject:
          'Cancelled event: Sample meeting @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: 'British canceled event subject from a normal sender without an event structure',
      message: {
        ...baseMessage,
        senderAddress: 'organizer@example.com',
        subject: 'Cancelled event: Sample meeting without the event structure',
      },
      expected: false,
    },
    {
      name: 'Japanese updated invitation subject from a normal sender',
      message: {
        ...baseMessage,
        subject:
          '更新された招待: 定例 @ 2026年12月30日 15:00 - 15:30 (GMT+9) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: 'invitation prefix without a calendar suffix from a normal sender',
      message: {
        ...baseMessage,
        subject: 'Invitation: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm',
      },
      expected: false,
    },
    {
      name: 'production invitation subject from Slack',
      message: {
        ...baseMessage,
        channel: 'slack' as const,
        senderAddress: 'organizer@example.com',
        subject:
          'Invitation: Weekly team sync @ Weekly from 3:30pm to 4pm on weekdays from Mon 4 Jan 2027 to Wed 31 Mar 2027 (GMT+9) (Calendar Owner)',
      },
      expected: false,
    },
    {
      name: 'production invitation subject from Chat',
      message: {
        ...baseMessage,
        channel: 'chat' as const,
        senderAddress: 'organizer@example.com',
        subject:
          'Invitation: Weekly team sync @ Weekly from 3:30pm to 4pm on weekdays from Mon 4 Jan 2027 to Wed 31 Mar 2027 (GMT+9) (Calendar Owner)',
      },
      expected: false,
    },
    {
      name: 'calendar notification sender with the full calendar subject',
      message: {
        ...baseMessage,
        senderAddress: 'notifier@calendar.google.com',
        subject:
          'Updated invitation: Weekly sync @ Thu 17 Dec 2026 11am - 11:30am (GMT+9) (someone)',
      },
      expected: true,
    },
    {
      name: 'accepted RSVP reply from the guest address',
      message: {
        ...baseMessage,
        senderAddress: 'guest@example.com',
        subject:
          'Accepted: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: 'declined RSVP reply from another sender domain',
      message: {
        ...baseMessage,
        senderAddress: 'guest@another.example.net',
        subject:
          'Declined: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+5:30) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: 'tentatively accepted RSVP reply with a negative offset',
      message: {
        ...baseMessage,
        senderAddress: 'guest@example.com',
        subject:
          'Tentatively accepted: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT-8) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: '承諾 RSVP reply with a Japanese calendar event shape',
      message: {
        ...baseMessage,
        senderAddress: 'guest@example.com',
        subject:
          '承諾: Sample meeting - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: '辞退 RSVP reply with a Japanese calendar event shape',
      message: {
        ...baseMessage,
        senderAddress: 'guest@example.com',
        subject:
          '辞退: Sample meeting - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: '仮承諾 RSVP reply with a Japanese calendar event shape',
      message: {
        ...baseMessage,
        senderAddress: 'guest@example.com',
        subject:
          '仮承諾: Sample meeting - 2026/12/22 (火) 17:00 ～ 18:00 (JST) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: 'Japanese RSVP prefix without a calendar event shape',
      message: {
        ...baseMessage,
        senderAddress: 'guest@example.com',
        subject: '承諾: 資料について',
      },
      expected: false,
    },
    {
      name: 'accepted RSVP reply with an offset without minutes',
      message: {
        ...baseMessage,
        senderAddress: 'guest@another.example.net',
        subject:
          'Accepted: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT-8) (Calendar Owner)',
      },
      expected: true,
    },
    {
      name: 'accepted subject without a calendar suffix',
      message: { ...baseMessage, subject: 'Accepted: your proposal' },
      expected: false,
    },
    {
      name: 'declined subject without a calendar suffix',
      message: { ...baseMessage, subject: 'Declined: Weekly sync' },
      expected: false,
    },
    {
      name: 'tentatively accepted subject without a calendar suffix',
      message: {
        ...baseMessage,
        subject: 'Tentatively accepted: Weekly sync without a GMT suffix',
      },
      expected: false,
    },
    {
      name: 'slack subject with an RSVP-shaped calendar subject',
      message: {
        ...baseMessage,
        channel: 'slack' as const,
        subject:
          'Declined: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
      },
      expected: false,
    },
    {
      name: 'chat subject with an RSVP-shaped calendar subject',
      message: {
        ...baseMessage,
        channel: 'chat' as const,
        subject:
          'Accepted: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
      },
      expected: false,
    },
    {
      name: 'reply-prefixed subject with an RSVP-shaped calendar subject',
      message: {
        ...baseMessage,
        subject:
          'Re: Declined: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Owner)',
      },
      expected: false,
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
      name: 'booking confirmation from the mailbox address',
      message: {
        ...baseMessage,
        senderAddress: 'mailbox@example.com',
        subject: '予約が完了しました: Weekly sync',
      },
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

  it('pins a real Google Calendar RSVP subject', () => {
    expect(
      isCalendarNotificationInboundMessage({
        ...baseMessage,
        senderAddress: 'guest@example.com',
        subject:
          'Accepted: Weekly sync @ Wed 30 Dec 2026 3pm - 3:30pm (GMT+9) (Calendar Owner)',
      }),
    ).toBe(true);
  });

  it('does not classify a long non-RSVP subject with a calendar prefix from a normal sender', () => {
    expect(
      isCalendarNotificationInboundMessage({
        ...baseMessage,
        subject: `Updated invitation${'x'.repeat(1001)}`,
      }),
    ).toBe(false);
  });

  it('does not classify a long RSVP-looking subject via the RSVP rule', () => {
    expect(
      isCalendarNotificationInboundMessage({
        ...baseMessage,
        subject: `Accepted: ${'meeting @ '.repeat(100)}not a calendar suffix`,
      }),
    ).toBe(false);
  });

  it('scales RSVP subject parsing linearly for repeated separators', () => {
    const timedCallCount = 20_000;
    const messageForSeparatorCount = (
      separatorCount: number,
    ): InboundMessage => ({
      ...baseMessage,
      subject: `Accepted: ${'meeting @ '.repeat(separatorCount)}not a calendar suffix`,
    });
    const smallInputMessage = messageForSeparatorCount(40);
    const largeInputMessage = messageForSeparatorCount(80);
    const elapsedFor = (message: InboundMessage): number => {
      const startedAt = process.threadCpuUsage();
      for (let callIndex = 0; callIndex < timedCallCount; callIndex += 1) {
        isCalendarNotificationInboundMessage(message);
      }
      const elapsed = process.threadCpuUsage(startedAt);
      return (elapsed.user + elapsed.system) / 1000;
    };
    elapsedFor(smallInputMessage);
    const samples = [0, 1, 2].map(() => ({
      smallElapsedMilliseconds: elapsedFor(smallInputMessage),
      largeElapsedMilliseconds: elapsedFor(largeInputMessage),
    }));
    const small = Math.min(
      ...samples.map((sample) => sample.smallElapsedMilliseconds),
    );
    const large = Math.min(
      ...samples.map((sample) => sample.largeElapsedMilliseconds),
    );
    expect(large / Math.max(small, 0.01)).toBeLessThan(6);
  });
});
