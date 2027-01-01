import { readFileSync } from 'fs';
import { join } from 'path';
import type { GmailMessageResource } from './inboundGmailMessage';
import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

type ResolveGmailCalendarDeclineModule = {
  resolveGmailCalendarDecline: (input: {
    gmailMessage: GmailMessageResource;
    observedAtIso: string;
    config: { ownerAddress: string; internalDomains: string[] } | undefined;
    fetchAttachment: (
      messageId: string,
      attachmentId: string,
    ) => Promise<Buffer>;
  }) => Promise<InboundMessage | null>;
};
const { resolveGmailCalendarDecline } =
  jest.requireActual<ResolveGmailCalendarDeclineModule>(
    './inboundCalendarDeclineGmail',
  );

type FixturePart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: {
    size?: number;
    text?: string;
    hadInlineData?: boolean;
    hadAttachmentId?: boolean;
    data?: string;
    attachmentId?: string;
  };
  parts?: FixturePart[];
};
type FixtureFile = { internalDate: string; payload: FixturePart };

// The fixture is a real Google decline reply (identifiers replaced) as read
// through the Gmail API with format=full, with each text body decoded into
// `body.text`. The Gmail API returns the body as base64url `body.data`, so the
// test re-encodes every `body.text` into that form before parsing.
const toGmailApiPart = (part: FixturePart): FixturePart => {
  const text = part.body?.text;
  return {
    ...part,
    body:
      text === undefined
        ? {
            size: part.body?.size,
            data: part.body?.data,
            attachmentId: part.body?.attachmentId,
          }
        : {
            size: part.body?.size,
            data: Buffer.from(text, 'utf8').toString('base64url'),
          },
    parts: part.parts?.map(toGmailApiPart),
  };
};

const isFixtureFile = (value: unknown): value is FixtureFile =>
  typeof value === 'object' &&
  value !== null &&
  'internalDate' in value &&
  typeof value.internalDate === 'string' &&
  'payload' in value &&
  typeof value.payload === 'object' &&
  value.payload !== null;
const parsedFixture: unknown = JSON.parse(
  readFileSync(
    join(__dirname, 'fixtures', 'google-calendar-decline-reply.json'),
    'utf8',
  ),
);
if (!isFixtureFile(parsedFixture))
  throw new Error('fixture does not have the Gmail message shape');
const fixture = parsedFixture;

const gmailMessage: GmailMessageResource = {
  id: 'sample-gmail-message-id',
  threadId: 'sample-gmail-thread-id',
  internalDate: fixture.internalDate,
  labelIds: ['INBOX'],
  payload: toGmailApiPart(fixture.payload),
};

const config = {
  ownerAddress: 'owner@example.org',
  internalDomains: ['internal.example.org'],
};
// Before the event start (2027-01-20T18:00:00Z) so the decline is a task target.
const observedAtIso = '2026-12-31T16:01:30.000Z';

describe('resolveGmailCalendarDecline with a real Google decline reply', () => {
  it('resolves the complete InboundMessage from the real sample', async () => {
    const fetchAttachment = jest.fn(async (): Promise<Buffer> => {
      throw new Error('the inline text/calendar body must not be re-fetched');
    });

    const result = await resolveGmailCalendarDecline({
      gmailMessage,
      observedAtIso,
      config,
      fetchAttachment,
    });

    const expectedBody = [
      'Calendar decline for Sample planning meeting.',
      'Event time: 2027-01-20T18:00:00.000Z',
      'Event ID: sampleeventid0123456789abc',
      'Calendar ID: sample-calendar@group.calendar.google.com',
      'Attendee: guest@example.com',
      'Display name: guest@example.com',
      'Comment: test',
    ].join('\n');
    const expected: InboundMessage = {
      channel: 'gmail',
      messageId: 'sample-gmail-message-id',
      conversationId: 'calendar-decline:sampleeventid0123456789abc',
      senderAddress: 'guest@example.com',
      senderDisplayName: 'guest@example.com',
      sentAtIso: '2026-12-31T16:01:00.000Z',
      subject:
        'Calendar decline: Sample planning meeting (2027-01-20T18:00:00.000Z)',
      body: expectedBody,
      isSentByMailbox: false,
      labelIds: [],
      origin: 'calendarDecline',
      category: 'action',
    };

    expect(result).toEqual(expected);
    expect(result?.body).toBe(expectedBody);
    expect(fetchAttachment).not.toHaveBeenCalled();
  });
});
