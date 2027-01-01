import type { InboundMessage } from '../../../domain/entities/inboundMessage/InboundMessage';
import { isCalendarNotificationInboundMessage } from '../../../domain/services/inboundMessage/inboundCalendarNotification';

type CalendarDecline = {
  eventId: string;
  eventSummary: string;
  startDateTimeIso: string;
  attendeeEmail: string;
  attendeeDisplayName: string | null;
  attendeeComment: string | null;
  calendarId: string | null;
};
const { calendarDeclineToInboundMessage } = jest.requireActual<{
  calendarDeclineToInboundMessage: (
    decline: CalendarDecline,
    observedAtIso: string,
    gmailMessageId: string,
  ) => InboundMessage;
}>('../../../domain/services/inboundMessage/inboundCalendarDecline');

describe('calendar decline reply ingest boundary', () => {
  it('routes a configured target decline as a direct action rather than a calendar notification', () => {
    const message = calendarDeclineToInboundMessage(
      {
        eventId: 'event-id-1',
        eventSummary: 'Sample meeting',
        startDateTimeIso: '2027-01-20T18:00:00.000Z',
        attendeeEmail: 'guest@example.com',
        attendeeDisplayName: 'Guest',
        attendeeComment: 'Cannot attend',
        calendarId: 'calendar-id@example.com',
      },
      '2026-12-31T00:00:00Z',
      'gmail-message-1',
    );
    expect(message.origin).toBe('calendarDecline');
    expect(Reflect.get(message, 'category')).toBe('action');
    expect(isCalendarNotificationInboundMessage(message)).toBe(false);
  });
});
