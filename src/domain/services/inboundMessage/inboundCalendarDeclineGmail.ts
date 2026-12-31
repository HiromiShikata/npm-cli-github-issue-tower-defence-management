import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { GmailMessageResource } from './inboundGmailMessage';
import {
  calendarDeclineFromGoogleReply as parseCalendarDeclineFromGoogleReply,
  calendarDeclineToInboundMessage,
  isCalendarDeclineTaskTarget,
  type CalendarDecline,
} from './inboundCalendarDecline';

type Header = { name: string; value: string };
type CalendarDeclineConfig = {
  ownerAddress: string;
  internalDomains: string[];
};

const headerValue = (
  headers: readonly Header[],
  name: string,
): string | undefined =>
  headers.find((header) => header.name.toLowerCase() === name.toLowerCase())
    ?.value;

const unfoldedLines = (text: string): string[] =>
  text
    .replace(/\r?\n[ \t]/g, '')
    .split(/\r?\n/)
    .filter(Boolean);

const unescape = (value: string): string =>
  value.replace(/\\([\\;,Nn])/g, (_match, character: string) =>
    character.toLowerCase() === 'n' ? '\n' : character,
  );

const splitContentLine = (
  line: string,
): { name: string; params: Map<string, string>; value: string } => {
  let separator = -1;
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === '"') quoted = !quoted;
    else if (!quoted && line[index] === ':') {
      separator = index;
      break;
    }
  }
  if (separator < 0)
    return { name: line.toUpperCase(), params: new Map(), value: '' };
  const pieces = line.slice(0, separator).split(';');
  const params = new Map<string, string>();
  for (const piece of pieces.slice(1)) {
    const equals = piece.indexOf('=');
    if (equals > 0)
      params.set(
        piece.slice(0, equals).toUpperCase(),
        piece.slice(equals + 1).replace(/^"|"$/g, ''),
      );
  }
  return {
    name: pieces[0].toUpperCase(),
    params,
    value: line.slice(separator + 1),
  };
};

const property = (
  lines: string[],
  name: string,
): ReturnType<typeof splitContentLine> | undefined =>
  lines.map(splitContentLine).find((line) => line.name === name);

const dateParts = (
  value: string,
): [number, number, number, number, number, number] | null => {
  const match = /^(\d{4})(\d{2})(\d{2})T?(\d{2})(\d{2})(\d{2})Z?$/.exec(value);
  if (match === null) return null;
  const parts = match.slice(1).map(Number);
  if (parts.length !== 6) return null;
  return [parts[0], parts[1], parts[2], parts[3], parts[4], parts[5]];
};

const localDateToUtc = (value: string, timeZone: string): Date | null => {
  const parts = dateParts(value);
  if (parts === null) return null;
  const base = Date.UTC(...parts);
  if (value.endsWith('Z')) return new Date(base);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const values = Object.fromEntries(
    formatter
      .formatToParts(new Date(base))
      .filter(({ type }) => type !== 'literal')
      .map(({ type, value: part }) => [type, Number(part)]),
  );
  const shownAsUtc = Date.UTC(
    values.year,
    values.month - 1,
    values.day,
    values.hour,
    values.minute,
    values.second,
  );
  return new Date(base - (shownAsUtc - base));
};

const dateValue = (
  line: ReturnType<typeof splitContentLine> | undefined,
  dateOnly = false,
): Date | null => {
  if (line === undefined) return null;
  if (line.params.get('VALUE') === 'DATE' || dateOnly) {
    const match = /^(\d{4})(\d{2})(\d{2})$/.exec(line.value);
    return match === null
      ? null
      : new Date(
          Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
        );
  }
  return localDateToUtc(line.value, line.params.get('TZID') ?? 'UTC');
};

export const calendarDeclineFromGoogleReply = (input: {
  headers: readonly Header[];
  icsText: string;
}): CalendarDecline | null => {
  const notification =
    headerValue(input.headers, 'X-Google-Calendar-Notification') ?? '';
  const authentication =
    headerValue(input.headers, 'Authentication-Results') ?? '';
  if (
    !/rsvpDeclined/i.test(notification) ||
    !/(^|[; ])dkim=pass(?:[; ]|$)/i.test(authentication) ||
    !/(^|[; ])header\.i=@google\.com(?:[; ]|$)/i.test(authentication)
  )
    return null;
  const lines = unfoldedLines(input.icsText);
  if (property(lines, 'METHOD')?.value.toUpperCase() !== 'REPLY') return null;
  const uid = property(lines, 'UID')?.value;
  if (uid === undefined || !uid.endsWith('@google.com')) return null;
  const attendee = lines
    .map(splitContentLine)
    .find(
      (line) =>
        line.name === 'ATTENDEE' &&
        line.params.get('PARTSTAT')?.toUpperCase() === 'DECLINED',
    );
  if (attendee === undefined) return null;
  const attendeeEmail = attendee.value
    .replace(/^mailto:/i, '')
    .trim()
    .toLowerCase();
  if (!attendeeEmail.includes('@')) return null;
  const startLine = property(lines, 'DTSTART');
  const start = dateValue(startLine);
  if (start === null) return null;
  const recurrence = property(lines, 'RECURRENCE-ID');
  const recurrenceDate =
    recurrence?.params.get('VALUE') === 'DATE'
      ? dateValue(recurrence, true)
      : dateValue(recurrence);
  const recurrenceId =
    recurrence === undefined || recurrenceDate === null
      ? ''
      : recurrence.params.get('VALUE') === 'DATE'
        ? recurrence.value
        : recurrenceDate.toISOString().replace(/[-:]/g, '').replace('.000', '');
  const eventId = `${uid.slice(0, -'@google.com'.length)}${recurrenceId === '' ? '' : `_${recurrenceId}`}`;
  const summary = property(lines, 'SUMMARY');
  const calendarId = property(lines, 'X-GOOGLE-CALID');
  return {
    eventId,
    eventSummary:
      summary === undefined ? '(no title)' : unescape(summary.value),
    startDateTimeIso: start.toISOString(),
    attendeeEmail,
    attendeeDisplayName: attendee.params.has('CN')
      ? unescape(attendee.params.get('CN') ?? '')
      : null,
    attendeeComment: attendee.params.has('X-RESPONSE-COMMENT')
      ? unescape(attendee.params.get('X-RESPONSE-COMMENT') ?? '')
      : null,
    calendarId: calendarId === undefined ? null : unescape(calendarId.value),
  };
};

const calendarPart = (
  part: GmailMessageResource['payload'],
): GmailMessageResource['payload'] | undefined => {
  if (part.mimeType?.toLowerCase() === 'text/calendar') return part;
  return (part.parts ?? [])
    .map(calendarPart)
    .find((child) => child !== undefined);
};

export const resolveGmailCalendarDecline = async (input: {
  gmailMessage: GmailMessageResource;
  observedAtIso: string;
  config: CalendarDeclineConfig | undefined;
  fetchAttachment: (messageId: string, attachmentId: string) => Promise<Buffer>;
}): Promise<InboundMessage | null> => {
  if (input.config === undefined) return null;
  const headers = input.gmailMessage.payload.headers ?? [];
  if (
    !/rsvpDeclined/i.test(
      headerValue(headers, 'X-Google-Calendar-Notification') ?? '',
    )
  )
    return null;
  const part = calendarPart(input.gmailMessage.payload);
  if (part === undefined) return null;
  let icsText: string;
  if (part.body?.data !== undefined)
    icsText = Buffer.from(part.body.data, 'base64url').toString('utf8');
  else if (part.body?.attachmentId !== undefined)
    icsText = (
      await input.fetchAttachment(input.gmailMessage.id, part.body.attachmentId)
    ).toString('utf8');
  else return null;
  const decline = parseCalendarDeclineFromGoogleReply({ headers, icsText });
  if (
    decline === null ||
    !isCalendarDeclineTaskTarget(decline, input.config, input.observedAtIso)
  )
    return null;
  return calendarDeclineToInboundMessage(
    decline,
    new Date(Number(input.gmailMessage.internalDate)).toISOString(),
    input.gmailMessage.id,
  );
};
