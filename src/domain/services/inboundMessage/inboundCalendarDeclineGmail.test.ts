import type { GmailMessageResource } from './inboundGmailMessage';
import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

type ResolveGmailCalendarDeclineInput = {
  gmailMessage: GmailMessageResource;
  observedAtIso: string;
  config: { ownerAddress: string; internalDomains: string[] } | undefined;
  fetchAttachment: (messageId: string, attachmentId: string) => Promise<Buffer>;
};
type ResolveGmailCalendarDeclineModule = {
  resolveGmailCalendarDecline: (
    input: ResolveGmailCalendarDeclineInput,
  ) => Promise<InboundMessage | null>;
};
const { resolveGmailCalendarDecline } =
  jest.requireActual<ResolveGmailCalendarDeclineModule>(
    './inboundCalendarDeclineGmail',
  );
const { calendarDeclineFromGoogleReply } = jest.requireActual<
  typeof import('./inboundCalendarDecline')
>('./inboundCalendarDecline');

const config = {
  ownerAddress: 'owner@example.com',
  internalDomains: ['internal.example.com'],
};
const observedAtIso = '2026-12-31T00:00:00Z';
const sentAtIso = '2027-01-02T03:04:05.000Z';

const ics = (attendeeEmail = 'guest@example.com') =>
  [
    'BEGIN:VCALENDAR',
    'METHOD:REPLY',
    'X-GOOGLE-CALID:calendar-id@example.com',
    'BEGIN:VEVENT',
    'DTSTART:20270120T180000Z',
    'UID:event-id-1@google.com',
    'SUMMARY:Sample meeting',
    `ATTENDEE;PARTSTAT=DECLINED;CN=Guest;X-RESPONSE-COMMENT="test":mailto:${attendeeEmail}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

const foldedIcs = [
  'BEGIN:VCALENDAR',
  'METHOD:REPLY',
  'X-GOOGLE-CALID:calendar-id@example.com',
  'BEGIN:VEVENT',
  'DTSTART:20270120T180000Z',
  'UID:event-id-1@google.com',
  'SUMMARY:Sample meeting',
  'ATTENDEE;PARTSTAT=DECLINED:mailto:guest@exa\r\n mple.com',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const encoded = (value: string): string =>
  Buffer.from(value).toString('base64url');

const gmailMessage = (
  options: {
    notification?: string;
    auth?: string;
    calendarBody?: { data?: string; attachmentId?: string };
    attendeeEmail?: string;
  } = {},
): GmailMessageResource => ({
  id: 'gmail-message-1',
  threadId: 'gmail-thread-1',
  internalDate: String(Date.parse(sentAtIso)),
  payload: {
    headers: [
      { name: 'From', value: 'Guest Example <guest@example.com>' },
      { name: 'Subject', value: 'Declined: Sample meeting' },
      {
        name: 'X-Google-Calendar-Notification',
        value: options.notification ?? 'rsvpDeclined,rsvpWithNote',
      },
      {
        name: 'Authentication-Results',
        value:
          options.auth ??
          'mx.example.com; dkim=pass header.i=@google.com header.s=x',
      },
    ],
    mimeType: 'multipart/mixed',
    parts: [
      {
        mimeType: 'text/calendar',
        body: options.calendarBody ?? {
          data: encoded(ics(options.attendeeEmail)),
        },
      },
    ],
  },
});

const input = (
  gmailMessageResource: GmailMessageResource,
  fetchAttachment: ResolveGmailCalendarDeclineInput['fetchAttachment'],
  options: { config?: typeof config | null } = {},
): ResolveGmailCalendarDeclineInput => ({
  gmailMessage: gmailMessageResource,
  observedAtIso,
  config: options.config === null ? undefined : (options.config ?? config),
  fetchAttachment,
});

describe('resolveGmailCalendarDecline', () => {
  it('returns null without calendar decline config and does not fetch an attachment', async () => {
    const fetchAttachment = jest.fn(
      async (_messageId: string, _attachmentId: string): Promise<Buffer> =>
        Buffer.from(ics()),
    );

    const result = await resolveGmailCalendarDecline(
      input(
        gmailMessage({ calendarBody: { attachmentId: 'attachment-1' } }),
        fetchAttachment,
        { config: null },
      ),
    );

    expect(result).toBeNull();
    expect(fetchAttachment).not.toHaveBeenCalled();
  });

  it('converts a configured target decline with inline calendar data', async () => {
    const fetchAttachment = jest.fn(
      async (_messageId: string, _attachmentId: string): Promise<Buffer> =>
        Buffer.from(ics()),
    );

    const result = await resolveGmailCalendarDecline(
      input(gmailMessage(), fetchAttachment),
    );

    expect(result).toEqual(
      expect.objectContaining({
        origin: 'calendarDecline',
        messageId: 'gmail-message-1',
        conversationId: 'calendar-decline:event-id-1',
        senderAddress: 'guest@example.com',
        sentAtIso,
      }),
    );
    expect(fetchAttachment).not.toHaveBeenCalled();
  });

  it('fetches the calendar attachment for a configured target decline', async () => {
    const fetchAttachment = jest.fn(
      async (_messageId: string, _attachmentId: string): Promise<Buffer> =>
        Buffer.from(ics()),
    );

    const result = await resolveGmailCalendarDecline(
      input(
        gmailMessage({ calendarBody: { attachmentId: 'attachment-1' } }),
        fetchAttachment,
      ),
    );

    expect(result).toEqual(
      expect.objectContaining({
        origin: 'calendarDecline',
        messageId: 'gmail-message-1',
        conversationId: 'calendar-decline:event-id-1',
      }),
    );
    expect(fetchAttachment).toHaveBeenCalledTimes(1);
    expect(fetchAttachment).toHaveBeenCalledWith(
      'gmail-message-1',
      'attachment-1',
    );
  });

  it('does not fetch a calendar attachment for a non-decline mail', async () => {
    const fetchAttachment = jest.fn(
      async (_messageId: string, _attachmentId: string): Promise<Buffer> =>
        Buffer.from(ics()),
    );

    const result = await resolveGmailCalendarDecline(
      input(
        gmailMessage({
          notification: 'rsvpAccepted',
          calendarBody: { attachmentId: 'attachment-1' },
        }),
        fetchAttachment,
      ),
    );

    expect(result).toBeNull();
    expect(fetchAttachment).toHaveBeenCalledTimes(0);
  });

  it('returns null for a decline addressed to the owner', async () => {
    const fetchAttachment = jest.fn(
      async (_messageId: string, _attachmentId: string): Promise<Buffer> =>
        Buffer.from(ics()),
    );

    const result = await resolveGmailCalendarDecline(
      input(
        gmailMessage({ attendeeEmail: 'owner@example.com' }),
        fetchAttachment,
      ),
    );

    expect(result).toBeNull();
    expect(fetchAttachment).not.toHaveBeenCalled();
  });

  it('returns null when Authentication-Results lacks dkim pass', async () => {
    const fetchAttachment = jest.fn(
      async (_messageId: string, _attachmentId: string): Promise<Buffer> =>
        Buffer.from(ics()),
    );

    const result = await resolveGmailCalendarDecline(
      input(
        gmailMessage({
          auth: 'mx.example.com; dkim=fail header.i=@google.com',
        }),
        fetchAttachment,
      ),
    );

    expect(result).toBeNull();
    expect(fetchAttachment).not.toHaveBeenCalled();
  });

  it('uses the same parser for a folded ICS through direct and Gmail resolution', async () => {
    const headers = gmailMessage().payload.headers ?? [];
    const direct = calendarDeclineFromGoogleReply({
      headers,
      icsText: foldedIcs,
    });
    const result = await resolveGmailCalendarDecline(
      input(
        gmailMessage({ calendarBody: { data: encoded(foldedIcs) } }),
        jest.fn(async (): Promise<Buffer> => Buffer.from(foldedIcs)),
      ),
    );

    expect(direct).toMatchObject({
      eventId: 'event-id-1',
      attendeeEmail: 'guest@example.com',
    });
    expect(result).toEqual(
      expect.objectContaining({
        conversationId: 'calendar-decline:event-id-1',
        senderAddress: 'guest@example.com',
      }),
    );
    expect({
      eventId: direct?.eventId,
      attendeeEmail: direct?.attendeeEmail,
    }).toEqual({
      eventId: result?.conversationId.replace('calendar-decline:', ''),
      attendeeEmail: result?.senderAddress,
    });
  });
});
