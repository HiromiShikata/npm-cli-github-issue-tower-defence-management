import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export type CalendarAttendeeInput = {
  email: string;
  displayName?: string | null;
  responseStatus?: string | null;
  comment?: string | null;
  self?: boolean;
  organizer?: boolean;
};

export type CalendarEventInput = {
  id: string;
  summary: string | null;
  status?: string | null;
  startDateTimeIso: string | null;
  attendees: CalendarAttendeeInput[];
};

export type CalendarDecline = {
  eventId: string;
  eventSummary: string;
  startDateTimeIso: string;
  attendeeEmail: string;
  attendeeDisplayName: string | null;
  attendeeComment: string | null;
};

export const calendarDeclineConversationIdPrefix = 'calendar-decline:';

export const calendarDeclineKeyOf = (
  eventId: string,
  attendeeEmail: string,
): string => `${eventId}\n${attendeeEmail.toLowerCase()}`;

const isInternalAddress = (
  email: string,
  internalDomains: string[],
): boolean => {
  const domain = email.toLowerCase().split('@').at(-1) ?? '';
  return internalDomains.some((internalDomain) => {
    const normalized = internalDomain.toLowerCase().replace(/^@/, '');
    return domain === normalized;
  });
};

export const detectNewCalendarDeclines = (input: {
  events: CalendarEventInput[];
  ownerAddress: string;
  internalDomains: string[];
  seenKeys: Set<string>;
  nowIso: string;
}): { declines: CalendarDecline[]; keys: string[] } => {
  const declines: CalendarDecline[] = [];
  const keys: string[] = [];
  const knownKeys = new Set(input.seenKeys);
  for (const event of input.events) {
    if (
      event.status === 'cancelled' ||
      event.startDateTimeIso === null ||
      Date.parse(event.startDateTimeIso) <= Date.parse(input.nowIso)
    )
      continue;
    const eventAttendeeKeys = new Set<string>();
    for (const attendee of event.attendees) {
      const email = attendee.email.toLowerCase();
      const key = calendarDeclineKeyOf(event.id, email);
      if (
        attendee.responseStatus !== 'declined' ||
        attendee.self ||
        attendee.organizer ||
        email === input.ownerAddress.toLowerCase() ||
        isInternalAddress(email, input.internalDomains) ||
        eventAttendeeKeys.has(key)
      )
        continue;
      eventAttendeeKeys.add(key);
      keys.push(key);
      if (!knownKeys.has(key)) {
        declines.push({
          eventId: event.id,
          eventSummary: event.summary ?? '(no title)',
          startDateTimeIso: event.startDateTimeIso,
          attendeeEmail: email,
          attendeeDisplayName: attendee.displayName ?? null,
          attendeeComment: attendee.comment ?? null,
        });
      }
      knownKeys.add(key);
    }
  }
  return { declines, keys };
};

export const calendarDeclineToInboundMessage = (
  decline: CalendarDecline,
  observedAtIso: string,
): InboundMessage => ({
  channel: 'gmail',
  messageId: `${calendarDeclineConversationIdPrefix}${decline.eventId}:${decline.attendeeEmail}`,
  conversationId: `${calendarDeclineConversationIdPrefix}${decline.eventId}`,
  senderAddress: decline.attendeeEmail,
  senderDisplayName: decline.attendeeDisplayName,
  sentAtIso: observedAtIso,
  subject: `Calendar decline: ${decline.eventSummary} (${decline.startDateTimeIso})`,
  body: [
    `Calendar decline for ${decline.eventSummary}.`,
    `Event time: ${decline.startDateTimeIso}`,
    `Event ID: ${decline.eventId}`,
    `Attendee: ${decline.attendeeEmail}`,
    `Display name: ${decline.attendeeDisplayName ?? '(no name)'}`,
    `Comment: ${decline.attendeeComment ?? '(no comment)'}`,
  ].join('\n'),
  isSentByMailbox: false,
  labelIds: [],
  origin: 'calendarDecline',
});
