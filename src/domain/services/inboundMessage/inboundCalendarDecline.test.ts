import {
  calendarDeclineKeyOf,
  calendarDeclineToInboundMessage,
  detectNewCalendarDeclines,
  type CalendarEventInput,
} from './inboundCalendarDecline';

const nowIso = '2026-12-28T00:00:00Z';
const ownerAddress = 'owner@example-company.test';
const internalDomains = ['example-company.test'];

const event = (
  overrides: Partial<CalendarEventInput> = {},
): CalendarEventInput => ({
  id: 'evt-0001',
  summary: 'Planning meeting',
  startDateTimeIso: '2026-12-29T10:00:00Z',
  attendees: [
    {
      email: 'Test.Attendee@example.net',
      displayName: 'Test Attendee',
      responseStatus: 'declined',
      comment: 'Cannot attend',
    },
  ],
  ...overrides,
});

describe('detectNewCalendarDeclines', () => {
  it('only includes events strictly after now and excludes past events from keys', () => {
    const result = detectNewCalendarDeclines({
      events: [
        event({ id: 'evt-past', startDateTimeIso: '2026-12-27T23:59:59Z' }),
        event({ id: 'evt-now', startDateTimeIso: nowIso }),
        event({ id: 'evt-future', startDateTimeIso: '2026-12-28T00:00:01Z' }),
      ],
      ownerAddress,
      internalDomains,
      seenKeys: new Set(),
      nowIso,
    });

    expect(result.declines.map((decline) => decline.eventId)).toEqual([
      'evt-future',
    ]);
    expect(result.keys).toEqual([
      calendarDeclineKeyOf('evt-future', 'test.attendee@example.net'),
    ]);
  });

  it('ignores cancelled and all-day events', () => {
    const result = detectNewCalendarDeclines({
      events: [
        event({ id: 'evt-cancelled', status: 'cancelled' }),
        event({ id: 'evt-all-day', startDateTimeIso: null }),
      ],
      ownerAddress,
      internalDomains,
      seenKeys: new Set(),
      nowIso,
    });

    expect(result).toEqual({ declines: [], keys: [] });
  });

  it('requires a declined external attendee who is neither self nor organizer nor owner', () => {
    const result = detectNewCalendarDeclines({
      events: [
        event({
          attendees: [
            {
              email: 'self@example.net',
              responseStatus: 'declined',
              self: true,
            },
            {
              email: 'organizer@example.net',
              responseStatus: 'declined',
              organizer: true,
            },
            { email: ownerAddress.toUpperCase(), responseStatus: 'declined' },
            {
              email: 'colleague@example-company.test',
              responseStatus: 'declined',
            },
            {
              email: 'guest@sub.example-company.test',
              responseStatus: 'declined',
            },
            { email: 'guest@another.example.net', responseStatus: 'declined' },
          ],
        }),
      ],
      ownerAddress,
      internalDomains,
      seenKeys: new Set(),
      nowIso,
    });

    expect(result.declines.map((decline) => decline.attendeeEmail)).toEqual([
      'guest@sub.example-company.test',
      'guest@another.example.net',
    ]);
  });

  it('returns seen declines in keys but not in new declines', () => {
    const key = calendarDeclineKeyOf('evt-0001', 'test.attendee@example.net');
    const result = detectNewCalendarDeclines({
      events: [event()],
      ownerAddress,
      internalDomains,
      seenKeys: new Set([key]),
      nowIso,
    });

    expect(result.declines).toEqual([]);
    expect(result.keys).toEqual([key]);
  });

  it('deduplicates the same declined attendee on one event', () => {
    const result = detectNewCalendarDeclines({
      events: [
        event({
          attendees: [
            { email: 'Guest@another.example.net', responseStatus: 'declined' },
            { email: 'guest@another.example.net', responseStatus: 'declined' },
          ],
        }),
      ],
      ownerAddress,
      internalDomains,
      seenKeys: new Set(),
      nowIso,
    });

    expect(result.declines).toHaveLength(1);
    expect(result.keys).toEqual([
      calendarDeclineKeyOf('evt-0001', 'guest@another.example.net'),
    ]);
  });

  it('returns one decline and key for each of two external attendees', () => {
    const result = detectNewCalendarDeclines({
      events: [
        event({
          attendees: [
            { email: 'first@another.example.net', responseStatus: 'declined' },
            { email: 'second@another.example.net', responseStatus: 'declined' },
          ],
        }),
      ],
      ownerAddress,
      internalDomains,
      seenKeys: new Set(),
      nowIso,
    });

    expect(result.declines.map((decline) => decline.attendeeEmail)).toEqual([
      'first@another.example.net',
      'second@another.example.net',
    ]);
    expect(result.keys).toEqual([
      calendarDeclineKeyOf('evt-0001', 'first@another.example.net'),
      calendarDeclineKeyOf('evt-0001', 'second@another.example.net'),
    ]);
  });

  it('ignores needsAction, accepted, and tentative attendees', () => {
    const result = detectNewCalendarDeclines({
      events: [
        event({
          attendees: [
            {
              email: 'needs-action@another.example.net',
              responseStatus: 'needsAction',
            },
            {
              email: 'accepted@another.example.net',
              responseStatus: 'accepted',
            },
            {
              email: 'tentative@another.example.net',
              responseStatus: 'tentative',
            },
          ],
        }),
      ],
      ownerAddress,
      internalDomains,
      seenKeys: new Set(),
      nowIso,
    });

    expect(result).toEqual({ declines: [], keys: [] });
  });
});

describe('calendarDeclineToInboundMessage', () => {
  it('converts a decline to the required inbound message', () => {
    const message = calendarDeclineToInboundMessage(
      {
        eventId: 'evt-0001',
        eventSummary: 'Planning meeting',
        startDateTimeIso: '2026-12-29T10:00:00Z',
        attendeeEmail: 'guest@another.example.net',
        attendeeDisplayName: 'Test Attendee',
        attendeeComment: 'Cannot attend',
      },
      '2026-12-28T01:02:03Z',
    );

    expect(message).toMatchObject({
      origin: 'calendarDecline',
      channel: 'gmail',
      messageId: 'calendar-decline:evt-0001:guest@another.example.net',
      conversationId: 'calendar-decline:evt-0001',
      senderAddress: 'guest@another.example.net',
      senderDisplayName: 'Test Attendee',
      sentAtIso: '2026-12-28T01:02:03Z',
      isSentByMailbox: false,
      labelIds: [],
    });
    expect(message.subject).toContain('Calendar decline: ');
    expect(message.subject).toContain('Planning meeting');
    expect(message.subject).toContain('2026-12-29T10:00:00Z');
    expect(message.subject).not.toMatch(
      /^(Declined: |Accepted: |Tentatively accepted: )/,
    );
    expect(message.body).toContain('Planning meeting');
    expect(message.body).toContain('2026-12-29T10:00:00Z');
    expect(message.body).toContain('evt-0001');
    expect(message.body).toContain('guest@another.example.net');
    expect(message.body).toContain('Test Attendee');
    expect(message.body).toContain('Cannot attend');
  });

  it('renders a null event summary as (no title) in subject and body', () => {
    const message = calendarDeclineToInboundMessage(
      {
        eventId: 'evt-0002',
        eventSummary: '(no title)',
        startDateTimeIso: '2026-12-30T11:00:00Z',
        attendeeEmail: 'guest@another.example.net',
        attendeeDisplayName: null,
        attendeeComment: null,
      },
      '2026-12-28T01:02:03Z',
    );

    expect(message.subject).toContain('Calendar decline: (no title)');
    expect(message.body).toContain('(no title)');
  });
});
