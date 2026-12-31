import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

type CalendarDecline = {
  eventId: string;
  eventSummary: string;
  startDateTimeIso: string;
  attendeeEmail: string;
  attendeeDisplayName: string | null;
  attendeeComment: string | null;
  calendarId: string | null;
};
type CalendarDeclineModule = {
  calendarDeclineFromGoogleReply: (input: {
    headers: ReadonlyArray<{ name: string; value: string }>;
    icsText: string;
  }) => CalendarDecline | null;
  calendarDeclineToInboundMessage: (
    decline: CalendarDecline,
    observedAtIso: string,
    gmailMessageId: string,
  ) => InboundMessage;
  isCalendarDeclineTaskTarget: (
    decline: CalendarDecline,
    config: { ownerAddress: string; internalDomains: string[] },
    nowIso: string,
  ) => boolean;
};
const {
  calendarDeclineFromGoogleReply,
  calendarDeclineToInboundMessage,
  isCalendarDeclineTaskTarget,
} = jest.requireActual<CalendarDeclineModule>('./inboundCalendarDecline');

const headers = (overrides: Record<string, string> = {}) => [
  { name: 'Subject', value: overrides.Subject ?? 'Declined: meeting' },
  {
    name: 'X-Google-Calendar-Notification',
    value: overrides.notification ?? 'rsvpDeclined,rsvpWithNote',
  },
  {
    name: 'Authentication-Results',
    value:
      overrides.auth ?? 'mx.example; dkim=pass header.i=@google.com header.s=x',
  },
];

const ics = (overrides: string[] = []) =>
  [
    'BEGIN:VCALENDAR',
    'METHOD:REPLY',
    'X-GOOGLE-CALID:calendar-id@example.com',
    'BEGIN:VEVENT',
    'DTSTART:20270120T180000Z',
    'UID:event-id-1@google.com',
    'SUMMARY:Sample meeting',
    'ATTENDEE;PARTSTAT=DECLINED;CN=Guest;X-RESPONSE-COMMENT="test":mailto:guest@example.com',
    ...overrides,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

describe('calendarDeclineFromGoogleReply', () => {
  it.each([
    ['English subject', 'Declined: Sample meeting'],
    ['Japanese subject', '辞退: Sample meeting'],
  ])('accepts a declined reply regardless of %s', (_name, subject) => {
    const decline = calendarDeclineFromGoogleReply({
      headers: headers({ Subject: subject }),
      icsText: ics(),
    });
    expect(decline).toMatchObject({
      eventId: 'event-id-1',
      eventSummary: 'Sample meeting',
      attendeeEmail: 'guest@example.com',
    });
  });

  it.each([
    [
      'accepted RSVP',
      'Accepted: Sample meeting',
      'PARTSTAT=ACCEPTED',
      'rsvpDeclined',
    ],
    [
      'missing decline token',
      'Declined: Sample meeting',
      'PARTSTAT=DECLINED',
      'other',
    ],
  ])('rejects %s', (_name, subject, partstat, notification) => {
    expect(
      calendarDeclineFromGoogleReply({
        headers: headers({ Subject: subject, notification }),
        icsText: ics([`ATTENDEE;${partstat}:mailto:guest@example.com`]),
      }),
    ).toBeNull();
  });

  it.each([
    'mx.example; dkim=fail header.i=@google.com',
    'mx.example; dkim=pass header.i=@evil.example',
  ])('rejects an unauthenticated sender: %s', (auth) => {
    expect(
      calendarDeclineFromGoogleReply({
        headers: headers({ auth }),
        icsText: ics(),
      }),
    ).toBeNull();
  });

  it('accepts the required Google authentication result', () => {
    expect(
      calendarDeclineFromGoogleReply({ headers: headers(), icsText: ics() }),
    ).not.toBeNull();
  });

  it.each([
    {
      name: 'single event UID',
      lines: [],
      expectedEventId: 'event-id-1',
      expectedStart: '2027-01-20T18:00:00.000Z',
    },
    {
      name: 'recurring UTC instance',
      lines: ['RECURRENCE-ID:20270121T013000Z'],
      expectedEventId: 'event-id-1_20270121T013000Z',
      expectedStart: '2027-01-20T18:00:00.000Z',
    },
    {
      name: 'recurring TZID instance converted to UTC',
      lines: [
        'DTSTART;TZID=Asia/Tokyo:20270121T090000',
        'RECURRENCE-ID;TZID=Asia/Tokyo:20270121T103000',
      ],
      expectedEventId: 'event-id-1_20270121T013000Z',
      expectedStart: '2027-01-21T00:00:00.000Z',
    },
    {
      name: 'recurring all-day instance',
      lines: [
        'DTSTART;VALUE=DATE:20270121',
        'RECURRENCE-ID;VALUE=DATE:20270121',
      ],
      expectedEventId: 'event-id-1_20270121',
      expectedStart: '2027-01-21T00:00:00.000Z',
    },
  ])(
    '$name derives the event ID and start time',
    ({ lines, expectedEventId, expectedStart }) => {
      const decline = calendarDeclineFromGoogleReply({
        headers: headers(),
        icsText: ics(lines),
      });
      expect(decline).toMatchObject({
        eventId: expectedEventId,
        startDateTimeIso: expectedStart,
      });
    },
  );

  it('rejects a UID that is not a Google UID', () => {
    expect(
      calendarDeclineFromGoogleReply({
        headers: headers(),
        icsText: ics(['UID:local-id']),
      }),
    ).toBeNull();
  });

  it.each([
    ['CRLF and a space', '\r\n '],
    ['LF and a space', '\n '],
    ['CRLF and a tab', '\r\n\t'],
  ])(
    'unfolds RFC 5545 folded lines without inserting whitespace for %s',
    (_name, fold) => {
      const folded = ics([
        `ATTENDEE;PARTSTAT=DECLINED;CN="Guest; Example";X-RESPONSE-COMMENT="a: b; c":mailto:guest@exa${fold}mple.com`,
      ]);
      const decline = calendarDeclineFromGoogleReply({
        headers: headers(),
        icsText: folded,
      });
      expect(decline).toMatchObject({
        attendeeEmail: 'guest@example.com',
        attendeeDisplayName: 'Guest; Example',
        attendeeComment: 'a: b; c',
      });
    },
  );

  it('reads a folded internal attendee address before applying the task target filter', () => {
    const decline = calendarDeclineFromGoogleReply({
      headers: headers(),
      icsText: ics([
        'ATTENDEE;PARTSTAT=DECLINED:mailto:guest@internal.\r\n example.com',
      ]),
    });
    expect(decline).toMatchObject({
      attendeeEmail: 'guest@internal.example.com',
    });
    if (decline === null) return;
    expect(
      isCalendarDeclineTaskTarget(
        decline,
        {
          ownerAddress: 'owner@example.com',
          internalDomains: ['internal.example.com'],
        },
        '2027-01-01T00:00:00Z',
      ),
    ).toBe(false);
  });
});

describe('isCalendarDeclineTaskTarget', () => {
  const decline = {
    eventId: 'event-id-1',
    eventSummary: 'Sample meeting',
    startDateTimeIso: '2027-01-20T18:00:00.000Z',
    attendeeEmail: 'guest@example.com',
    attendeeDisplayName: 'Guest',
    attendeeComment: null,
    calendarId: 'calendar-id@example.com',
  };
  const config = {
    ownerAddress: 'owner@example.com',
    internalDomains: ['internal.example'],
  };
  it.each([
    [
      'owner address',
      { ...decline, attendeeEmail: 'OWNER@EXAMPLE.COM' },
      false,
    ],
    [
      'internal domain',
      { ...decline, attendeeEmail: 'guest@INTERNAL.EXAMPLE' },
      false,
    ],
    [
      'past event',
      { ...decline, startDateTimeIso: '2026-12-31T00:00:00.000Z' },
      false,
    ],
    ['future external event', decline, true],
  ])('%s determines whether a task target exists', (_name, value, expected) => {
    expect(
      isCalendarDeclineTaskTarget(value, config, '2027-01-01T00:00:00Z'),
    ).toBe(expected);
  });
});

describe('calendarDeclineToInboundMessage', () => {
  it('uses the Gmail message ID and includes all decline details', () => {
    const message = calendarDeclineToInboundMessage(
      {
        eventId: 'event-id-1',
        eventSummary: 'Sample meeting',
        startDateTimeIso: '2027-01-20T18:00:00.000Z',
        attendeeEmail: 'guest@example.com',
        attendeeDisplayName: 'Guest Example',
        attendeeComment: 'Cannot attend',
        calendarId: 'calendar-id@example.com',
      },
      '2026-12-31T01:02:03Z',
      'gmail-message-1',
    );
    expect(message).toEqual(
      expect.objectContaining({
        origin: 'calendarDecline',
        category: 'action',
        channel: 'gmail',
        messageId: 'gmail-message-1',
        conversationId: 'calendar-decline:event-id-1',
        senderAddress: 'guest@example.com',
        sentAtIso: '2026-12-31T01:02:03Z',
        isSentByMailbox: false,
        labelIds: [],
      }),
    );
    expect(message.body).toContain('Calendar decline for Sample meeting');
    expect(message.body).toContain('Event time: 2027-01-20T18:00:00.000Z');
    expect(message.body).toContain('Event ID: event-id-1');
    expect(message.body).toContain('Calendar ID: calendar-id@example.com');
    expect(message.body).toContain('Attendee: guest@example.com');
    expect(message.body).toContain('Display name: Guest Example');
    expect(message.body).toContain('Comment: Cannot attend');
  });
});
