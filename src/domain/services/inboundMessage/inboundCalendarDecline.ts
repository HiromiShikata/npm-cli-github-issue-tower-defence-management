import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export type CalendarDecline = {
  eventId: string;
  eventSummary: string;
  startDateTimeIso: string;
  attendeeEmail: string;
  attendeeDisplayName: string | null;
  attendeeComment: string | null;
  calendarId: string | null;
};

export const calendarDeclineConversationIdPrefix = 'calendar-decline:';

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

export const calendarDeclineToInboundMessage = (
  decline: CalendarDecline,
  observedAtIso: string,
  gmailMessageId: string,
): InboundMessage => ({
  channel: 'gmail',
  messageId: gmailMessageId,
  conversationId: `${calendarDeclineConversationIdPrefix}${decline.eventId}`,
  senderAddress: decline.attendeeEmail,
  senderDisplayName: decline.attendeeDisplayName,
  sentAtIso: observedAtIso,
  subject: `Calendar decline: ${decline.eventSummary} (${decline.startDateTimeIso})`,
  body: [
    `Calendar decline for ${decline.eventSummary}.`,
    `Event time: ${decline.startDateTimeIso}`,
    `Event ID: ${decline.eventId}`,
    `Calendar ID: ${decline.calendarId ?? '(no calendar ID)'}`,
    `Attendee: ${decline.attendeeEmail}`,
    `Display name: ${decline.attendeeDisplayName ?? '(no name)'}`,
    `Comment: ${decline.attendeeComment ?? '(no comment)'}`,
  ].join('\n'),
  isSentByMailbox: false,
  labelIds: [],
  origin: 'calendarDecline',
  category: 'action',
});

export const isCalendarDeclineTaskTarget = (
  decline: CalendarDecline,
  config: { ownerAddress: string; internalDomains: string[] },
  nowIso: string,
): boolean =>
  decline.attendeeEmail.toLowerCase() !== config.ownerAddress.toLowerCase() &&
  !isInternalAddress(decline.attendeeEmail, config.internalDomains) &&
  Date.parse(decline.startDateTimeIso) > Date.parse(nowIso);

type CalendarHeader = { name: string; value: string };
const calendarHeaderValue = (
  headers: readonly CalendarHeader[],
  name: string,
): string | undefined =>
  headers.find((header) => header.name.toLowerCase() === name.toLowerCase())
    ?.value;
const calendarLines = (text: string): string[] =>
  text
    .replace(/\r?\n[ \t]/g, ' ')
    .split(/\r?\n/)
    .filter(Boolean);
const calendarUnescape = (value: string): string =>
  value.replace(/\\([\\;,Nn])/g, (_match, character: string) =>
    character.toLowerCase() === 'n' ? '\n' : character,
  );
const calendarProperty = (
  line: string,
): { name: string; params: Map<string, string>; value: string } => {
  let separator = -1,
    quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === '"') quoted = !quoted;
    else if (!quoted && line[index] === ':') {
      separator = index;
      break;
    }
  }
  const prefix = line.slice(0, separator < 0 ? line.length : separator);
  const pieces: string[] = [];
  let pieceStart = 0,
    inQuotes = false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (prefix[index] === '"') inQuotes = !inQuotes;
    else if (prefix[index] === ';' && !inQuotes) {
      pieces.push(prefix.slice(pieceStart, index));
      pieceStart = index + 1;
    }
  }
  pieces.push(prefix.slice(pieceStart));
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
    value: separator < 0 ? '' : line.slice(separator + 1),
  };
};
const calendarFind = (
  lines: string[],
  name: string,
): ReturnType<typeof calendarProperty> | undefined =>
  lines
    .map(calendarProperty)
    .reverse()
    .find((line) => line.name === name);
const calendarDateParts = (value: string): number[] | null => {
  const match = /^(\d{4})(\d{2})(\d{2})T?(\d{2})(\d{2})(\d{2})Z?$/.exec(value);
  return match === null ? null : match.slice(1).map(Number);
};
const calendarDate = (
  line: ReturnType<typeof calendarProperty> | undefined,
): Date | null => {
  if (line === undefined) return null;
  if (line.params.get('VALUE') === 'DATE') {
    const match = /^(\d{4})(\d{2})(\d{2})$/.exec(line.value);
    return match === null
      ? null
      : new Date(
          Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
        );
  }
  const parts = calendarDateParts(line.value);
  if (parts === null) return null;
  const base = Date.UTC(
    parts[0],
    parts[1] - 1,
    parts[2],
    parts[3],
    parts[4],
    parts[5],
  );
  if (line.value.endsWith('Z')) return new Date(base);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: line.params.get('TZID') ?? 'UTC',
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
      .map(({ type, value }) => [type, Number(value)]),
  );
  return new Date(
    base -
      (Date.UTC(
        values.year,
        values.month - 1,
        values.day,
        values.hour,
        values.minute,
        values.second,
      ) -
        base),
  );
};
export const calendarDeclineFromGoogleReply = (input: {
  headers: readonly CalendarHeader[];
  icsText: string;
}): CalendarDecline | null => {
  const notification =
      calendarHeaderValue(input.headers, 'X-Google-Calendar-Notification') ??
      '',
    authentication =
      calendarHeaderValue(input.headers, 'Authentication-Results') ?? '';
  if (
    !/rsvpDeclined/i.test(notification) ||
    !/(^|[; ])dkim=pass(?:[; ]|$)/i.test(authentication) ||
    !/(^|[; ])header\.i=@google\.com(?:[; ]|$)/i.test(authentication)
  )
    return null;
  const lines = calendarLines(input.icsText);
  if (calendarFind(lines, 'METHOD')?.value.toUpperCase() !== 'REPLY')
    return null;
  const uid = calendarFind(lines, 'UID')?.value,
    attendee = lines
      .map(calendarProperty)
      .reverse()
      .find((line) => line.name === 'ATTENDEE');
  const start = calendarDate(calendarFind(lines, 'DTSTART'));
  if (
    uid === undefined ||
    !uid.endsWith('@google.com') ||
    attendee === undefined ||
    attendee.params.get('PARTSTAT')?.toUpperCase() !== 'DECLINED' ||
    start === null
  )
    return null;
  const recurrence = calendarFind(lines, 'RECURRENCE-ID'),
    recurrenceDate = calendarDate(recurrence),
    recurrenceId =
      recurrence === undefined || recurrenceDate === null
        ? ''
        : recurrence.params.get('VALUE') === 'DATE'
          ? recurrence.value
          : recurrenceDate
              .toISOString()
              .replace(/[-:]/g, '')
              .replace('.000', '');
  const email = attendee.value
    .replace(/^mailto:/i, '')
    .trim()
    .toLowerCase();
  if (!email.includes('@')) return null;
  const summary = calendarFind(lines, 'SUMMARY'),
    calendarId = calendarFind(lines, 'X-GOOGLE-CALID');
  return {
    eventId: `${uid.slice(0, -'@google.com'.length)}${recurrenceId === '' ? '' : `_${recurrenceId}`}`,
    eventSummary:
      summary === undefined ? '(no title)' : calendarUnescape(summary.value),
    startDateTimeIso: start.toISOString(),
    attendeeEmail: email,
    attendeeDisplayName: attendee.params.has('CN')
      ? calendarUnescape(attendee.params.get('CN') ?? '')
      : null,
    attendeeComment: attendee.params.has('X-RESPONSE-COMMENT')
      ? calendarUnescape(attendee.params.get('X-RESPONSE-COMMENT') ?? '')
      : null,
    calendarId:
      calendarId === undefined ? null : calendarUnescape(calendarId.value),
  };
};
